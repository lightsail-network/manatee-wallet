import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from './protocol';
import { PROTOCOL, protocolError } from './protocol';
import { PopupTransport, type PopupWindow } from './transport';

/** A window and its opener, with what each received. */
function fakeWindow(withOpener = true) {
  const sent: { message: unknown; target: string }[] = [];
  const opener = { postMessage: (message: unknown, target: string) => void sent.push({ message, target }) };
  const listeners = { message: new Set<(e: MessageEvent) => void>(), pagehide: new Set<() => void>(), beforeunload: new Set<() => void>() };
  let closed = false;
  const win: PopupWindow = {
    opener: withOpener ? opener : null,
    addEventListener: ((type: 'message' | 'pagehide' | 'beforeunload', l: never) => listeners[type].add(l)) as PopupWindow['addEventListener'],
    removeEventListener: ((type: 'message' | 'pagehide' | 'beforeunload', l: never) => listeners[type].delete(l)) as PopupWindow['removeEventListener'],
    close: () => {
      closed = true;
    },
  };
  const deliver = (data: unknown, origin: string, source: unknown = opener) => {
    for (const l of listeners.message) l({ data, origin, source } as MessageEvent);
  };
  return { win, opener, sent, deliver, hide: () => listeners.pagehide.forEach((l) => l()),
    unload: () => listeners.beforeunload.forEach((l) => l()), closed: () => closed };
}

const request = (over: Record<string, unknown> = {}) => ({ protocol: PROTOCOL, type: 'request', v: 1, id: 'r1', method: 'getAddress', params: {}, ...over });

function started(network: 'mainnet' | 'testnet' | 'local' = 'testnet') {
  const w = fakeWindow();
  const t = new PopupTransport(w.win, network, 60_000);
  const got: { request: Request; origin: string }[] = [];
  const cancel = vi.fn();
  t.start({ request: (request, origin) => void got.push({ request, origin }), cancel });
  return { ...w, t, got, cancel };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('PopupTransport', () => {
  it('says ready to the opener, to any origin, holding nothing private', () => {
    const s = started();
    expect(s.sent).toEqual([{ message: { protocol: PROTOCOL, type: 'ready', versions: [1], wallet: { name: 'Manatee Wallet', rdns: 'com.manateewallet', version: '1' } }, target: '*' }]);
  });

  it('says ready once, even when started again', () => {
    const s = started();
    s.t.start({ request: vi.fn(), cancel: vi.fn() });
    expect(s.sent).toHaveLength(1);
  });

  it('knows when it was opened directly', () => {
    const w = fakeWindow(false);
    expect(new PopupTransport(w.win, 'testnet').start({ request: vi.fn(), cancel: vi.fn() })).toBe('no-opener');
  });

  it('takes the first request from the opener, and answers only its origin, once', () => {
    const s = started();
    s.deliver(request(), 'https://site.example');
    expect(s.got).toEqual([{ request: { id: 'r1', method: 'getAddress' }, origin: 'https://site.example' }]);
    s.t.signed({ signedTxXdr: 'AAAA', txHash: 'ab' });
    s.t.respond({ result: { address: 'C' } });
    s.t.respond({ result: { address: 'other' } });
    expect(s.sent.slice(1)).toEqual([
      { message: { protocol: PROTOCOL, type: 'event', id: 'r1', event: 'signed', data: { signedTxXdr: 'AAAA', txHash: 'ab' } }, target: 'https://site.example' },
      { message: { protocol: PROTOCOL, type: 'response', id: 'r1', result: { address: 'C' } }, target: 'https://site.example' },
    ]);
    expect(s.t.answered).toBe(true);
  });

  it('sends an error and a result together, for a transaction sent that did not succeed', () => {
    const s = started();
    s.deliver(request(), 'https://site.example');
    const error = protocolError('outcome-unknown');
    s.t.respond({ error, result: { txHash: 'ab', status: 'unknown' } });
    expect(s.sent.at(-1)).toEqual({ message: { protocol: PROTOCOL, type: 'response', id: 'r1', result: { txHash: 'ab', status: 'unknown' }, error }, target: 'https://site.example' });
  });

  it('ignores messages from anyone but the opener', () => {
    const s = started();
    s.deliver(request(), 'https://site.example', {});
    s.deliver(request(), 'https://site.example', null);
    s.deliver(request(), 'https://site.example', s.win);
    expect(s.got).toEqual([]);
  });

  it('ignores an opaque origin, and anything that is not a request', () => {
    const s = started();
    s.deliver(request(), 'null');
    s.deliver({ protocol: PROTOCOL, type: 'response', id: 'r1', result: {} }, 'https://site.example');
    s.deliver('hello', 'https://site.example');
    expect(s.got).toEqual([]);
    s.deliver(request(), 'https://site.example');
    expect(s.got).toHaveLength(1);
  });

  it('takes one request per window: a second is ignored, from any origin', () => {
    const s = started();
    s.deliver(request(), 'https://site.example');
    s.deliver(request({ id: 'r2', method: 'signTransaction', params: { xdr: 'A' } }), 'https://site.example');
    s.deliver(request({ id: 'r3' }), 'https://other.example');
    expect(s.got).toHaveLength(1);
  });

  it('refuses http on mainnet with -5 before anything is shown', () => {
    const s = started('mainnet');
    s.deliver(request(), 'http://localhost:3000');
    expect(s.got[0]?.request).toMatchObject({ method: 'refused', error: { code: -5, reason: 'unsupported-option', message: 'On mainnet, Manatee Wallet takes requests from https sites only.' } });
  });

  it('says what this network takes when it refuses a plain-http site', () => {
    for (const network of ['testnet', 'local'] as const) {
      const s = started(network);
      s.deliver(request(), 'http://example.com');
      expect(s.got[0]?.request).toMatchObject({
        method: 'refused',
        error: { code: -5, reason: 'unsupported-option', message: 'Manatee Wallet takes requests from https sites, and from http://localhost, 127.0.0.1 or [::1] on this machine.' },
      });
    }
  });

  it('hears a cancel only for its request, from the same origin', () => {
    const s = started();
    s.deliver({ protocol: PROTOCOL, type: 'cancel', id: 'r1' }, 'https://site.example');
    s.deliver(request(), 'https://site.example');
    s.deliver({ protocol: PROTOCOL, type: 'cancel', id: 'r2' }, 'https://site.example');
    s.deliver({ protocol: PROTOCOL, type: 'cancel', id: 'r1' }, 'https://other.example');
    s.deliver({ protocol: PROTOCOL, type: 'cancel', id: 'r1' }, 'https://site.example', {});
    expect(s.cancel).not.toHaveBeenCalled();
    s.deliver({ protocol: PROTOCOL, type: 'cancel', id: 'r1' }, 'https://site.example');
    expect(s.cancel).toHaveBeenCalledOnce();
  });

  it('says closing to the site that asked when the window goes, and nothing before a request', () => {
    const s = started();
    s.hide();
    expect(s.sent).toHaveLength(1);
    s.deliver(request(), 'https://site.example');
    s.unload();
    s.hide();
    expect(s.sent.at(-1)).toEqual({ message: { protocol: PROTOCOL, type: 'closing' }, target: 'https://site.example' });
    expect(s.sent.filter((m) => (m.message as { type: string }).type === 'closing')).toHaveLength(1);
  });

  it('closes itself when no request comes within a minute', () => {
    const s = started();
    vi.advanceTimersByTime(59_999);
    expect(s.closed()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(s.closed()).toBe(true);
    const t = started();
    t.deliver(request(), 'https://site.example');
    vi.advanceTimersByTime(120_000);
    expect(t.closed()).toBe(false);
  });

  it('answers the origin that asked even if the opener moved on', () => {
    const s = started();
    s.deliver(request(), 'https://site.example');
    // The opener navigated elsewhere: its messages now come from another origin.
    s.deliver({ protocol: PROTOCOL, type: 'cancel', id: 'r1' }, 'https://evil.example');
    expect(s.cancel).not.toHaveBeenCalled();
    s.t.respond({ result: {} });
    expect(s.sent.at(-1)?.target).toBe('https://site.example');
  });
});
