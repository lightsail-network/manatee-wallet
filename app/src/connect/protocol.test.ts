import { describe, expect, it } from 'vitest';
import { PROTOCOL, originAllowed, originParts, protocolError, readIncoming, readyMessage, siteName } from './protocol';

const request = (over: Record<string, unknown> = {}) => ({ protocol: PROTOCOL, type: 'request', v: 1, id: 'abc', method: 'getAddress', params: {}, sdk: { name: 'x', version: '1' }, ...over });

describe('protocolError', () => {
  it('gives the outcomes of a transaction the wallet sent -2, as SEP-43 gives the network', () => {
    for (const reason of ['submission-failed', 'transaction-failed', 'transaction-expired', 'outcome-unknown'] as const) {
      expect(protocolError(reason)).toMatchObject({ code: -2, reason });
    }
    expect(protocolError('transaction-failed', ['txFailed'])).toMatchObject({ ext: ['txFailed'] });
  });
});

describe('readIncoming', () => {
  it('ignores anything that is not a message of this protocol', () => {
    for (const data of [null, undefined, 1, 'request', [], {}, { type: 'request' }, { ...request(), protocol: 'other' }, { protocol: PROTOCOL, type: 'ready' }, { protocol: PROTOCOL, type: 'response', id: 'abc' }]) {
      expect(readIncoming(data)).toBeNull();
    }
  });

  it('ignores a request or cancel without a usable id', () => {
    for (const id of [undefined, '', 5, {}, 'x'.repeat(129)]) {
      expect(readIncoming(request({ id }))).toBeNull();
      expect(readIncoming({ protocol: PROTOCOL, type: 'cancel', id })).toBeNull();
    }
    expect(readIncoming({ protocol: PROTOCOL, type: 'cancel', id: 'abc' })).toEqual({ type: 'cancel', id: 'abc' });
  });

  it('reads the three methods, with their options', () => {
    expect(readIncoming(request())).toEqual({ type: 'request', request: { id: 'abc', method: 'getAddress' } });
    expect(readIncoming(request({ method: 'signTransaction', params: { xdr: 'AAAA', opts: { networkPassphrase: 'N', address: 'C', submit: true } } }))).toEqual({
      type: 'request',
      request: { id: 'abc', method: 'signTransaction', xdr: 'AAAA', opts: { networkPassphrase: 'N', address: 'C', submit: true } },
    });
    expect(readIncoming(request({ method: 'signTransaction', params: { xdr: 'AAAA' } }))).toMatchObject({ request: { opts: { networkPassphrase: null, address: null, submit: false } } });
    expect(readIncoming(request({ method: 'signAuthEntry', params: { authEntry: 'BBBB', opts: { address: 'C' } } }))).toEqual({
      type: 'request',
      request: { id: 'abc', method: 'signAuthEntry', authEntry: 'BBBB', opts: { networkPassphrase: null, address: 'C' } },
    });
  });

  it('answers what it does not take, with the right code and reason', () => {
    const refused = (data: unknown) => {
      const r = readIncoming(data);
      if (r?.type !== 'request' || r.request.method !== 'refused') throw new Error(`not refused: ${JSON.stringify(r)}`);
      return { code: r.request.error.code, reason: r.request.error.reason };
    };
    expect(refused(request({ method: 'signMessage' }))).toEqual({ code: -5, reason: 'unsupported-method' });
    expect(refused(request({ method: 'getCapabilities' }))).toEqual({ code: -5, reason: 'unsupported-method' });
    expect(refused(request({ method: 'getNetwork' }))).toEqual({ code: -5, reason: 'unsupported-method' });
    expect(refused(request({ method: { toString: () => 'x' } }))).toEqual({ code: -5, reason: 'unsupported-method' });
    expect(refused(request({ method: '__proto__' }))).toEqual({ code: -5, reason: 'unsupported-method' });
    expect(refused(request({ v: 2 }))).toEqual({ code: -5, reason: 'unsupported-option' });
    expect(refused(request({ v: '1' }))).toEqual({ code: -5, reason: 'unsupported-option' });
    expect(refused(request({ method: 'signTransaction', params: { xdr: 'A', opts: { submitUrl: 'https://x' } } }))).toEqual({ code: -5, reason: 'unsupported-option' });
    expect(refused(request({ method: 'signTransaction', params: { xdr: 'A', opts: { submit: 'yes' } } }))).toEqual({ code: -3, reason: 'invalid-transaction' });
    expect(refused(request({ method: 'signTransaction', params: { xdr: 'A', opts: { networkPassphrase: 5 } } }))).toEqual({ code: -3, reason: 'network-mismatch' });
    expect(refused(request({ method: 'signAuthEntry', params: { authEntry: 'A', opts: { address: ['C'] } } }))).toEqual({ code: -3, reason: 'address-mismatch' });
    expect(refused(request({ method: 'signAuthEntry', params: { authEntry: 'A', opts: 'x' } }))).toEqual({ code: -3, reason: 'invalid-xdr' });
    expect(refused(request({ params: [] }))).toEqual({ code: -3, reason: 'invalid-xdr' });
  });

  it('does not echo a long or strange method name back', () => {
    const r = readIncoming(request({ method: 'x'.repeat(500) }));
    expect(r?.type === 'request' && r.request.method === 'refused' && r.request.error.message).not.toContain('xxxxxxxxxx');
  });
});

describe('messages to the site', () => {
  it('says ready with the versions and the wallet, and nothing else', () => {
    expect(readyMessage()).toEqual({ protocol: PROTOCOL, type: 'ready', versions: [1], wallet: { name: 'Manatee Wallet', rdns: 'com.manateewallet', version: '1' } });
  });

  it('gives every error a code, a message and its reason', () => {
    expect(protocolError('user-rejected')).toMatchObject({ code: -4, reason: 'user-rejected' });
    expect(protocolError('unsupported-source')).toMatchObject({ code: -5 });
    expect(protocolError('rpc-unavailable')).toMatchObject({ code: -2 });
    expect(protocolError('submission-failed', ['txBadSeq'])).toMatchObject({ code: -2, ext: ['txBadSeq'] });
    expect(protocolError('timeout')).toMatchObject({ code: -1 });
    expect(protocolError('expired').ext).toBeUndefined();
  });
});

describe('who may ask', () => {
  it('takes https everywhere, plain http from this machine off mainnet only', () => {
    expect(originAllowed('https://crossmesh.xyz', 'mainnet')).toBe(true);
    expect(originAllowed('https://a.b.example.org:8443', 'mainnet')).toBe(true);
    for (const local of ['http://localhost:3000', 'http://127.0.0.1:5173', 'http://[::1]:8080', 'http://localhost']) {
      expect(originAllowed(local, 'mainnet'), local).toBe(false);
      expect(originAllowed(local, 'testnet'), local).toBe(true);
      expect(originAllowed(local, 'local'), local).toBe(true);
    }
    for (const bad of ['null', 'http://example.com', 'http://localhost.evil.com', 'http://127.0.0.2', 'file://', 'data:text/html,x', 'https://crossmesh.xyz/', 'HTTPS://CROSSMESH.XYZ', 'chrome-extension://abc', '', 'https://']) {
      expect(originAllowed(bad, 'testnet'), bad).toBe(false);
    }
  });

  it('shows the scheme and any subdomains light, the last two labels and the port bold', () => {
    expect(originParts('https://crossmesh.xyz')).toEqual({ lead: 'https://', domain: 'crossmesh.xyz', port: '' });
    expect(originParts('https://earn.example.org')).toEqual({ lead: 'https://earn.', domain: 'example.org', port: '' });
    expect(originParts('https://crossmesh.xyz.evil.com')).toEqual({ lead: 'https://crossmesh.xyz.', domain: 'evil.com', port: '' });
    expect(originParts('http://localhost:3000')).toEqual({ lead: 'http://', domain: 'localhost', port: ':3000' });
    expect(originParts('http://127.0.0.1:5173')).toEqual({ lead: 'http://', domain: '127.0.0.1', port: ':5173' });
    expect(originParts('http://[::1]:80')).toMatchObject({ domain: '[::1]' });
    expect(originParts('https://xn--crssmesh-x2a.xyz')).toMatchObject({ domain: 'xn--crssmesh-x2a.xyz' });
    expect(siteName('https://earn.example.org:8443')).toBe('earn.example.org:8443');
  });
});
