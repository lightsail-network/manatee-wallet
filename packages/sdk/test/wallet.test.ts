import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ManateeWallet, type PendingWindow, SDK_VERSION } from '../src/index.js';
import { STORAGE_KEY } from '../src/storage.js';
import { ADDRESS, FakeWindow, flush, HASH, OTHER, SOURCE, TESTNET_ORIGIN, XDR } from './fake.js';

const TESTNET = 'Test SDF Network ; September 2015';
const PUBLIC = 'Public Global Stellar Network ; September 2015';
/** A contract's return value: base64 XDR of ScVal u32 7. */

let win: FakeWindow;
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  win = new FakeWindow();
  vi.stubGlobal('window', win);
  fetchSpy = vi.fn(() => {
    throw new Error('the SDK must not use the network');
  });
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  // No request ever touches the network, and no other storage key is used.
  expect(fetchSpy).not.toHaveBeenCalled();
  expect([...win.localStorage.touched].filter((k) => k !== STORAGE_KEY)).toEqual([]);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const testnet = () => new ManateeWallet({ network: 'testnet' });

/** Connects: getAddress through a window that answers. */
async function connect(wallet: ManateeWallet) {
  const answer = wallet.getAddress();
  win.popup.ready();
  win.popup.respond({ result: { address: ADDRESS, sourceAccount: SOURCE } });
  return answer;
}

describe('setting up', () => {
  it('knows the two wallet sites and nothing else', () => {
    expect(new ManateeWallet({ network: 'mainnet' }).walletOrigin).toBe('https://app.manateewallet.com');
    expect(testnet().walletOrigin).toBe(TESTNET_ORIGIN);
    expect(() => new ManateeWallet({ network: 'futurenet' as 'testnet' })).toThrow(TypeError);
  });

  it('takes a wallet on this machine, for working on the wallet, and nothing else', () => {
    expect(new ManateeWallet({ network: 'testnet', walletUrl: 'http://localhost:5173' }).walletOrigin).toBe('http://localhost:5173');
    expect(new ManateeWallet({ network: 'testnet', walletUrl: 'http://127.0.0.1:4000/' }).walletOrigin).toBe('http://127.0.0.1:4000');
    for (const bad of [
      'https://evil.example',
      'http://example.com:5173',
      'https://localhost:5173',
      'http://localhost:5173/connect',
      'http://localhost:5173/?x=1',
      'http://user@localhost:5173',
      'http://localhost.evil.example',
      'http://[::1]:5173',
      'javascript:alert(1)',
      'not a url',
    ]) {
      expect(() => new ManateeWallet({ network: 'testnet', walletUrl: bad }), bad).toThrow(TypeError);
    }
  });

  it('carries the version of its package', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(SDK_VERSION).toBe(pkg.version);
  });
});

describe('answered here, without a window', () => {
  it('getNetwork', async () => {
    expect(await testnet().getNetwork()).toEqual({ network: 'TESTNET', networkPassphrase: TESTNET });
    expect(await new ManateeWallet({ network: 'mainnet' }).getNetwork()).toEqual({ network: 'PUBLIC', networkPassphrase: PUBLIC });
    expect(win.open).not.toHaveBeenCalled();
  });

  it('signMessage is not supported: -5', async () => {
    const { error } = await testnet().signMessage('hello');
    expect(error).toMatchObject({ code: -5, reason: 'unsupported-method' });
    expect(win.open).not.toHaveBeenCalled();
  });

  it('a request for another network: -3 network-mismatch', async () => {
    const { error } = await testnet().signTransaction(XDR, { networkPassphrase: PUBLIC });
    expect(error).toEqual({ code: -3, reason: 'network-mismatch', message: 'The site asked for Mainnet. This is the Testnet wallet.' });
    expect((await testnet().signAuthEntry(XDR, { networkPassphrase: 'Some other ; network' })).error).toMatchObject({ code: -3, reason: 'network-mismatch' });
    expect(win.open).not.toHaveBeenCalled();
  });

  it('something that is not base64 XDR: -3 invalid-xdr', async () => {
    expect((await testnet().signTransaction('not xdr!')).error).toMatchObject({ code: -3, reason: 'invalid-xdr' });
    expect((await testnet().signAuthEntry('')).error).toMatchObject({ code: -3, reason: 'invalid-xdr' });
    expect((await testnet().signTransaction(42 as unknown as string)).error).toMatchObject({ code: -3, reason: 'invalid-xdr' });
    expect(win.open).not.toHaveBeenCalled();
  });

  it('options of the wrong type: -3', async () => {
    expect((await testnet().signTransaction(XDR, { submit: 'yes' as unknown as boolean })).error).toMatchObject({ code: -3 });
    expect((await testnet().signTransaction(XDR, { address: 7 as unknown as string })).error).toMatchObject({ code: -3 });
    expect(win.open).not.toHaveBeenCalled();
  });
});

describe('the handshake', () => {
  it('opens /connect in a 420 x 720 window with a random name, waits for ready, then sends the request to the wallet only', async () => {
    const wallet = testnet();
    const answer = wallet.getAddress();
    expect(win.open).toHaveBeenCalledTimes(1);
    const popup = win.popup;
    expect(popup.url).toBe(`${TESTNET_ORIGIN}/connect`);
    expect(popup.name).toMatch(/^manatee-[0-9a-f]{24}$/);
    expect(popup.features).toMatch(/^popup,width=420,height=720,left=\d+,top=\d+$/);
    expect(popup.features).not.toMatch(/noopener|noreferrer/);
    // Nothing is sent before the window says it is ready.
    expect(popup.sent).toEqual([]);

    popup.ready();
    expect(popup.sent).toHaveLength(1);
    const [{ message, targetOrigin }] = popup.sent as [{ message: Record<string, unknown>; targetOrigin: string }];
    expect(targetOrigin).toBe(TESTNET_ORIGIN);
    expect(message).toEqual({
      protocol: 'stellar-wallet-popup',
      type: 'request',
      v: 1,
      id: expect.stringMatching(/^[0-9a-f]{32}$/),
      method: 'getAddress',
      params: {},
      sdk: { name: '@lightsail-network/manatee-wallet-sdk', version: SDK_VERSION },
    });

    popup.respond({ result: { address: ADDRESS, sourceAccount: SOURCE, extra: 'dropped' } });
    expect(await answer).toEqual({ address: ADDRESS, sourceAccount: SOURCE });
    // The SDK leaves the window to the wallet, which closes it itself.
    expect(popup.closedBySdk).toBe(false);
    expect(win.listeners.size).toBe(0);
  });

  it('gives each window its own name and each request its own id', async () => {
    const wallet = testnet();
    await connect(wallet);
    const first = win.popup;
    const second = wallet.signTransaction(XDR);
    win.popup.ready();
    win.popup.respond({ result: { signedTxXdr: XDR, signerAddress: ADDRESS } });
    await second;
    expect(win.popups).toHaveLength(2);
    expect(win.popup.name).not.toBe(first.name);
    expect(win.popup.requests[0]!.id).not.toBe(first.requests[0]!.id);
  });

  it('remembers the address on the site, under one key, until disconnect()', async () => {
    const wallet = testnet();
    await connect(wallet);
    expect(JSON.parse(win.localStorage.items.get(STORAGE_KEY)!)).toEqual({ [TESTNET_ORIGIN]: { address: ADDRESS, sourceAccount: SOURCE } });
    expect(await testnet().getAddress()).toEqual({ address: ADDRESS, sourceAccount: SOURCE });
    expect(win.open).toHaveBeenCalledTimes(1);
    // A mainnet wallet on the same site has its own entry.
    void new ManateeWallet({ network: 'mainnet' }).getAddress();
    expect(win.open).toHaveBeenCalledTimes(2);

    wallet.disconnect();
    expect(win.localStorage.items.has(STORAGE_KEY)).toBe(false);
    void wallet.getAddress();
    expect(win.open).toHaveBeenCalledTimes(3);
  });

  it('ignores a remembered entry it cannot read', async () => {
    win.localStorage.items.set(STORAGE_KEY, JSON.stringify({ [TESTNET_ORIGIN]: { address: 'nope' } }));
    void testnet().getAddress();
    expect(win.open).toHaveBeenCalledTimes(1);
    win.localStorage.items.set(STORAGE_KEY, '{not json');
    void new ManateeWallet({ network: 'mainnet' }).getAddress();
    expect(win.open).toHaveBeenCalledTimes(2);
  });

  it('works without storage', async () => {
    win.localStorage.throwing = true;
    const wallet = testnet();
    expect(await connect(wallet)).toEqual({ address: ADDRESS, sourceAccount: SOURCE });
    wallet.disconnect();
  });

  it('fills in the connected address and the network, and sends the options without the signal', async () => {
    const wallet = testnet();
    await connect(wallet);
    const answer = wallet.signTransaction(XDR, { submit: true, signal: new AbortController().signal });
    win.popup.ready();
    expect(win.popup.requests[0]).toMatchObject({ method: 'signTransaction', params: { xdr: XDR, opts: { networkPassphrase: TESTNET, address: ADDRESS, submit: true } } });
    win.popup.respond({ result: { signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'success' } });
    expect(await answer).toEqual({ signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'success' });

    const entry = wallet.signAuthEntry(XDR, { address: ADDRESS });
    win.popup.ready();
    expect(win.popup.requests[0]).toMatchObject({ method: 'signAuthEntry', params: { authEntry: XDR, opts: { networkPassphrase: TESTNET, address: ADDRESS } } });
    win.popup.respond({ result: { signedAuthEntry: XDR, signerAddress: ADDRESS } });
    expect(await entry).toEqual({ signedAuthEntry: XDR, signerAddress: ADDRESS });
  });

  it('passes the wallet’s error on as sent, with its reason', async () => {
    const answer = testnet().signTransaction(XDR);
    win.popup.ready();
    const error = { code: -3, message: 'Calls to the wallet itself can only be made in the wallet.', reason: 'forbidden-invocation', ext: ['wallet'] };
    win.popup.respond({ error: { ...error, extra: 1 } });
    expect(await answer).toEqual({ error });
  });

  it('forgets the address when the wallet says it holds another account', async () => {
    const wallet = testnet();
    await connect(wallet);
    const answer = wallet.signTransaction(XDR);
    win.popup.ready();
    win.popup.respond({ error: { code: -3, message: 'Another wallet', reason: 'address-mismatch' } });
    expect((await answer).error?.reason).toBe('address-mismatch');
    expect(win.localStorage.items.has(STORAGE_KEY)).toBe(false);
  });

  it('turns down a ready that does not speak version 1, and closes the window', async () => {
    const answer = testnet().getAddress();
    win.popup.ready([2]);
    expect(await answer).toMatchObject({ error: { code: -1, reason: 'wallet-unreachable' } });
    expect(win.popup.closedBySdk).toBe(true);
  });
});

describe('who is listened to', () => {
  it('ignores messages from another origin, another window, or not of the protocol', async () => {
    const answer = testnet().getAddress();
    const popup = win.popup;
    const otherWindow = {};
    const ready = { protocol: 'stellar-wallet-popup', type: 'ready', versions: [1] };
    // Right window, wrong origin; right origin, wrong window; no window.
    win.dispatch(ready, 'https://evil.example', popup);
    win.dispatch(ready, 'https://app.manateewallet.com', popup);
    win.dispatch(ready, TESTNET_ORIGIN, otherWindow);
    win.dispatch(ready, TESTNET_ORIGIN, null);
    win.dispatch(ready, TESTNET_ORIGIN, win);
    // Not the protocol, or not a message at all.
    for (const data of [null, 'ready', 42, [ready], { ...ready, protocol: 'other' }, { protocol: 'stellar-wallet-popup' }, { ...ready, type: 7 }]) popup.say(data);
    // A ready without versions.
    popup.say({ protocol: 'stellar-wallet-popup', type: 'ready' });
    expect(popup.sent).toEqual([]);

    popup.ready();
    expect(popup.requests).toHaveLength(1);
    const id = popup.requests[0]!.id as string;

    // Answers for another request, from elsewhere, or of unknown kinds.
    const result = { address: OTHER };
    popup.respond({ result }, 'f'.repeat(32));
    popup.say({ protocol: 'stellar-wallet-popup', type: 'response', result });
    popup.say({ protocol: 'stellar-wallet-popup', type: 'response', id: Number.NaN, result });
    win.dispatch({ protocol: 'stellar-wallet-popup', type: 'response', id, result }, 'https://evil.example', popup);
    win.dispatch({ protocol: 'stellar-wallet-popup', type: 'response', id, result }, TESTNET_ORIGIN, otherWindow);
    popup.say({ protocol: 'stellar-wallet-popup', type: 'surprise', id, result });
    let settled = false;
    void answer.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);

    popup.respond({ result: { address: ADDRESS } }, id);
    expect(await answer).toEqual({ address: ADDRESS });
  });

  it('ignores a response sent before the request', async () => {
    const answer = testnet().getAddress();
    const popup = win.popup;
    win.popup.respond({ result: { address: OTHER } }, 'anything');
    popup.ready();
    popup.respond({ result: { address: ADDRESS } });
    expect(await answer).toEqual({ address: ADDRESS });
  });

  it('turns answers it cannot read into -1 wallet-violation', async () => {
    const cases: Array<[() => Promise<{ error?: { code: number; reason?: string } | undefined }>, Record<string, unknown>]> = [
      [() => testnet().getAddress(), { result: { address: 'GABC' } }],
      [() => testnet().getAddress(), { result: { address: ADDRESS, sourceAccount: ADDRESS } }],
      [() => testnet().getAddress(), { result: 'yes' }],
      [() => testnet().getAddress(), {}],
      [() => testnet().getAddress(), { error: { code: 'bad', message: 'x' } }],
      [() => testnet().getAddress(), { error: { code: -1, message: 'x', ext: 'not a list' } }],
      [() => testnet().signTransaction(XDR, { address: ADDRESS }), { result: { signedTxXdr: XDR, signerAddress: SOURCE } }],
      [() => testnet().signTransaction(XDR), { result: { signedTxXdr: '%%%', signerAddress: ADDRESS } }],
      [() => testnet().signTransaction(XDR, { submit: true }), { result: { signedTxXdr: XDR, signerAddress: ADDRESS, txHash: 'xyz', status: 'success' } }],
      [() => testnet().signTransaction(XDR), { result: { signedTxXdr: XDR, signerAddress: '' } }],
      // With submit: true an answer without error is a success, with its hash.
      [() => testnet().signTransaction(XDR, { submit: true }), { result: { signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'pending' } }],
      [() => testnet().signTransaction(XDR, { submit: true }), { result: { signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'unknown' } }],
      [() => testnet().signTransaction(XDR, { submit: true }), { result: { signedTxXdr: XDR, signerAddress: ADDRESS, status: 'success' } }],
      [() => testnet().signAuthEntry(XDR, { address: ADDRESS }), { result: { signedAuthEntry: XDR, signerAddress: OTHER } }],
      [() => testnet().signAuthEntry(XDR), { result: { signedAuthEntry: 5, signerAddress: ADDRESS } }],
    ];
    for (const [call, body] of cases) {
      const answer = call();
      win.popup.ready();
      win.popup.respond(body);
      expect((await answer).error, JSON.stringify(body)).toMatchObject({ code: -1, reason: 'wallet-violation' });
    }
  });
});

describe('when the window does not get through', () => {
  it('blocked: -1 popup-blocked, for a null window, a window closed at once, or a throw', async () => {
    for (const opening of ['blocked', 'closed', 'throws'] as const) {
      win.opening = opening;
      expect((await testnet().getAddress()).error).toMatchObject({ code: -1, reason: 'popup-blocked' });
    }
    expect(win.listeners.size).toBe(0);
    // Nothing is left in flight.
    win.opening = 'open';
    void testnet().getAddress();
    expect(win.popups.at(-1)!.closed).toBe(false);
  });

  it('no ready within 15 s: -1 wallet-unreachable, and the SDK closes the window', async () => {
    const answer = testnet().getAddress();
    await vi.advanceTimersByTimeAsync(14_999);
    let settled = false;
    void answer.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await answer).error).toMatchObject({ code: -1, reason: 'wallet-unreachable' });
    expect((await answer).error?.message).toMatch(/same-origin-allow-popups/);
    expect(win.popup.closedBySdk).toBe(true);
    expect(win.listeners.size).toBe(0);
  });

  it('closed before ready (as when the page’s COOP cuts it off): -1 wallet-unreachable', async () => {
    const answer = testnet().getAddress();
    win.popup.shut();
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await answer).error).toMatchObject({ code: -1, reason: 'wallet-unreachable' });
  });

  it('no window object at all (rendering on a server): -1', async () => {
    vi.stubGlobal('window', undefined);
    expect((await testnet().getAddress()).error).toMatchObject({ code: -1, reason: 'wallet-unreachable' });
    vi.stubGlobal('window', win);
  });
});

describe('closing', () => {
  it('closed by the person after the request: -4 popup-closed', async () => {
    const answer = testnet().signTransaction(XDR);
    win.popup.ready();
    win.popup.shut();
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await answer).error).toMatchObject({ code: -4, reason: 'popup-closed' });
    expect(win.listeners.size).toBe(0);
  });

  it('a response sent just before the window closed still counts', async () => {
    const answer = testnet().getAddress();
    win.popup.ready();
    win.popup.shut();
    await vi.advanceTimersByTimeAsync(400); // the closed check sees it
    win.popup.respond({ result: { address: ADDRESS } });
    expect(await answer).toEqual({ address: ADDRESS });
  });

  it('the closing message after the request: -4 popup-closed', async () => {
    const answer = testnet().getAddress();
    win.popup.ready();
    win.popup.closing();
    expect((await answer).error).toMatchObject({ code: -4, reason: 'popup-closed' });
  });

  it('a reload in the window loses the request, and it is not sent again', async () => {
    const answer = testnet().getAddress();
    const popup = win.popup;
    popup.ready();
    popup.ready();
    expect((await answer).error).toMatchObject({ code: -4, reason: 'popup-closed' });
    expect(popup.requests).toHaveLength(1);
  });

  it('closed while it waits, after the signed event: -1 outcome-unknown, with the transaction and its hash', async () => {
    const wallet = testnet();
    await connect(wallet);
    const answer = wallet.signTransaction(XDR, { submit: true });
    win.popup.ready();
    win.popup.signed({ signedTxXdr: XDR, txHash: HASH });
    win.popup.closing();
    expect(await answer).toEqual({ error: expect.objectContaining({ code: -1, reason: 'outcome-unknown' }), signedTxXdr: XDR, txHash: HASH, status: 'unknown', signerAddress: ADDRESS });
  });

  it('closed after the signed event, seen by the closed check; the latest envelope counts', async () => {
    const answer = testnet().signTransaction(XDR, { submit: true, address: ADDRESS });
    win.popup.ready();
    win.popup.signed({ signedTxXdr: 'AAAA', txHash: 'cd'.repeat(32) });
    win.popup.signed({ signedTxXdr: XDR, txHash: HASH });
    win.popup.shut();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await answer).toEqual({ error: expect.objectContaining({ code: -1, reason: 'outcome-unknown' }), signedTxXdr: XDR, txHash: HASH, status: 'unknown', signerAddress: ADDRESS });
  });

  it('closed after the signed event of a request without a known address: no signer', async () => {
    const answer = testnet().signTransaction(XDR, { submit: true });
    win.popup.ready();
    win.popup.signed({ signedTxXdr: XDR, txHash: HASH });
    win.popup.closing();
    expect(await answer).toEqual({ error: expect.objectContaining({ code: -1, reason: 'outcome-unknown' }), signedTxXdr: XDR, txHash: HASH, status: 'unknown' });
  });

  it('a signed event for another request, or unreadable, is ignored', async () => {
    const answer = testnet().signTransaction(XDR, { submit: true, address: ADDRESS });
    win.popup.ready();
    win.popup.signed({ signedTxXdr: XDR, txHash: HASH }, 'other');
    win.popup.signed({ signedTxXdr: XDR, txHash: 'short' });
    win.popup.say({ protocol: 'stellar-wallet-popup', type: 'event', id: win.popup.requests[0]!.id, event: 'other', data: { signedTxXdr: XDR, txHash: HASH } });
    win.popup.closing();
    expect((await answer).error).toMatchObject({ code: -4, reason: 'popup-closed' });
  });

  it('the response after a signed event is the answer', async () => {
    const answer = testnet().signTransaction(XDR, { submit: true, address: ADDRESS });
    win.popup.ready();
    win.popup.signed({ signedTxXdr: XDR, txHash: HASH });
    win.popup.respond({ result: { signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'success' } });
    expect(await answer).toEqual({ signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'success' });
  });
});

describe('submit: true, the outcome on the ledger', () => {
  /** A request sent by the wallet: the window ready, the signed event heard. */
  function sending(opts: { address?: string } = { address: ADDRESS }) {
    const answer = testnet().signTransaction(XDR, { submit: true, ...opts });
    win.popup.ready();
    win.popup.signed({ signedTxXdr: XDR, txHash: HASH });
    return answer;
  }

  it('succeeded: no error, with the hash', async () => {
    const answer = sending();
    win.popup.respond({ result: { signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'success' } });
    const { error, status, txHash } = await answer;
    expect(error).toBeUndefined();
    expect({ status, txHash }).toEqual({ status: 'success', txHash: HASH });
  });

  it('passes on only the fields it knows', async () => {
    const answer = sending();
    win.popup.respond({ result: { signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'success', returnValue: 'AAAAAwAAAAc=', ledger: 501 } });
    expect(await answer).toEqual({ signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'success' });
  });

  it('failed on the ledger: -2 transaction-failed, with the transaction and its hash', async () => {
    const answer = sending();
    const error = { code: -2, message: 'The transaction failed on the ledger.', reason: 'transaction-failed', ext: ['txFailed', 'invokeHostFunctionTrapped'] };
    win.popup.respond({ error, result: { signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'failed' } });
    expect(await answer).toEqual({ error, signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'failed' });
  });

  it('refused when sent: -2 submission-failed, and nothing else', async () => {
    const answer = sending();
    const error = { code: -2, message: 'The network refused the transaction.', reason: 'submission-failed', ext: ['txBadSeq'] };
    win.popup.respond({ error });
    expect(await answer).toEqual({ error });
  });

  it('expired before it landed: -2 transaction-expired', async () => {
    const answer = sending();
    const error = { code: -2, message: 'The transaction expired.', reason: 'transaction-expired' };
    win.popup.respond({ error });
    expect(await answer).toEqual({ error });
  });

  it('no final answer in time: -2 outcome-unknown from the wallet, with the transaction and its hash', async () => {
    const answer = sending();
    const error = { code: -2, message: 'Not known yet.', reason: 'outcome-unknown' };
    win.popup.respond({ error, result: { signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'unknown' } });
    expect(await answer).toEqual({ error, signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'unknown' });
  });

  it('keeps the error and drops what came with it when that cannot be read', async () => {
    const error = { code: -2, message: 'Not known yet.', reason: 'outcome-unknown' };
    for (const result of [
      'yes',
      { signedTxXdr: XDR, txHash: 'short', status: 'unknown' },
      { signedTxXdr: XDR, txHash: HASH, status: 'success' },
      { signedTxXdr: XDR, txHash: HASH, status: 'unknown', signerAddress: OTHER },
    ]) {
      const answer = sending();
      win.popup.respond({ error, result });
      expect(await answer, JSON.stringify(result)).toEqual({ error });
    }
  });

  it('without submit, a result alongside an error is not taken, and a status is not passed on', async () => {
    const error = { code: -3, message: 'No.', reason: 'expired' };
    let answer = testnet().signTransaction(XDR, { address: ADDRESS });
    win.popup.ready();
    win.popup.respond({ error, result: { signedTxXdr: XDR, txHash: HASH, status: 'unknown' } });
    expect(await answer).toEqual({ error });
    answer = testnet().signTransaction(XDR, { address: ADDRESS });
    win.popup.ready();
    win.popup.respond({ result: { signedTxXdr: XDR, signerAddress: ADDRESS, txHash: HASH, status: 'success' } });
    expect(await answer).toEqual({ signedTxXdr: XDR, signerAddress: ADDRESS });
  });
});

describe('aborting', () => {
  it('an aborted signal: -1 aborted, and no window', async () => {
    const controller = new AbortController();
    controller.abort();
    const wallet = testnet();
    expect((await wallet.getAddress({ signal: controller.signal })).error).toMatchObject({ code: -1, reason: 'aborted' });
    expect((await wallet.signTransaction(XDR, { signal: controller.signal })).error).toMatchObject({ code: -1, reason: 'aborted' });
    expect(win.open).not.toHaveBeenCalled();
  });

  it('before ready: closes the window, sends nothing', async () => {
    const controller = new AbortController();
    const answer = testnet().getAddress({ signal: controller.signal });
    controller.abort();
    expect((await answer).error).toMatchObject({ code: -1, reason: 'aborted' });
    expect(win.popup.closedBySdk).toBe(true);
    expect(win.popup.sent).toEqual([]);
  });

  it('after the request: sends cancel to the wallet and closes the window', async () => {
    const controller = new AbortController();
    const answer = testnet().signAuthEntry(XDR, { signal: controller.signal });
    const popup = win.popup;
    popup.ready();
    controller.abort();
    expect((await answer).error).toMatchObject({ code: -1, reason: 'aborted' });
    expect(popup.sent.at(-1)).toEqual({ message: { protocol: 'stellar-wallet-popup', type: 'cancel', id: popup.requests[0]!.id }, targetOrigin: TESTNET_ORIGIN });
    expect(popup.closedBySdk).toBe(true);
    // A late response changes nothing.
    popup.respond({ result: { signedAuthEntry: XDR, signerAddress: ADDRESS } });
  });

  it('after the signed event: too late to cancel; outcome-unknown with the transaction, and the window stays to send it', async () => {
    const controller = new AbortController();
    const answer = testnet().signTransaction(XDR, { submit: true, address: ADDRESS, signal: controller.signal });
    const popup = win.popup;
    popup.ready();
    popup.signed({ signedTxXdr: XDR, txHash: HASH });
    controller.abort();
    expect(await answer).toEqual({ error: expect.objectContaining({ code: -1, reason: 'outcome-unknown' }), signedTxXdr: XDR, txHash: HASH, status: 'unknown', signerAddress: ADDRESS });
    expect(popup.closedBySdk).toBe(false);
    expect(popup.sent.filter((s) => s.message.type === 'cancel')).toEqual([]);
  });
});

describe('one request at a time', () => {
  it('a second request while one is open: -3 busy, no second window', async () => {
    const wallet = testnet();
    const first = wallet.getAddress();
    expect((await wallet.signTransaction(XDR)).error).toMatchObject({ code: -3, reason: 'busy' });
    expect(win.open).toHaveBeenCalledTimes(1);
    win.popup.ready();
    win.popup.respond({ result: { address: ADDRESS } });
    await first;
    // Free again.
    void wallet.signTransaction(XDR);
    expect(win.open).toHaveBeenCalledTimes(2);
  });

  it('free again after a failure', async () => {
    const wallet = testnet();
    win.opening = 'blocked';
    await wallet.getAddress();
    win.opening = 'open';
    const answer = wallet.getAddress();
    win.popup.shut();
    await vi.advanceTimersByTimeAsync(1_000);
    await answer;
    void wallet.getAddress();
    expect(win.open).toHaveBeenCalledTimes(3);
  });
});

describe('prepare()', () => {
  it('opens the window at once; the request made later goes to it', async () => {
    const wallet = testnet();
    const pending = wallet.prepare();
    expect(win.open).toHaveBeenCalledTimes(1);
    win.popup.ready();
    expect(win.popup.sent).toEqual([]);
    // Something asynchronous happens here; then the request.
    await vi.advanceTimersByTimeAsync(5_000);
    const answer = pending.signTransaction(XDR, { address: ADDRESS });
    expect(win.open).toHaveBeenCalledTimes(1);
    expect(win.popup.requests).toHaveLength(1);
    win.popup.respond({ result: { signedTxXdr: XDR, signerAddress: ADDRESS } });
    expect(await answer).toEqual({ signedTxXdr: XDR, signerAddress: ADDRESS });
    // The window served its request; the next one opens a new window.
    void pending.signAuthEntry(XDR);
    expect(win.open).toHaveBeenCalledTimes(2);
  });

  it('holds the one request slot until it is used or closed', async () => {
    const wallet = testnet();
    const pending = wallet.prepare();
    expect((await wallet.getAddress()).error).toMatchObject({ reason: 'busy' });
    const busy = wallet.prepare();
    expect((await busy.signTransaction(XDR)).error).toMatchObject({ reason: 'busy' });
    expect(win.open).toHaveBeenCalledTimes(1);
    expect(await busy.getNetwork()).toMatchObject({ network: 'TESTNET' });
    pending.close();
    expect(win.popup.closedBySdk).toBe(true);
    void wallet.getAddress();
    expect(win.open).toHaveBeenCalledTimes(2);
  });

  it('a blocked window is reported by the first request', async () => {
    win.opening = 'blocked';
    const pending = testnet().prepare();
    expect((await pending.getAddress()).error).toMatchObject({ code: -1, reason: 'popup-blocked' });
  });

  it('a window closed before the request: -4 popup-closed', async () => {
    const pending = testnet().prepare();
    win.popup.ready();
    win.popup.closing(); // ignored before a request: it may be a reload
    win.popup.shut();
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await pending.signTransaction(XDR)).error).toMatchObject({ code: -4, reason: 'popup-closed' });
  });

  it('no ready within 15 s: the request gets -1 wallet-unreachable', async () => {
    const pending = testnet().prepare();
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await pending.getAddress()).error).toMatchObject({ code: -1, reason: 'wallet-unreachable' });
  });

  it('a request made before ready waits for it', async () => {
    const pending = testnet().prepare();
    const answer = pending.getAddress();
    expect(win.popup.sent).toEqual([]);
    win.popup.ready();
    win.popup.respond({ result: { address: ADDRESS } });
    expect(await answer).toEqual({ address: ADDRESS });
  });

  // A request the SDK turns down itself, before sending anything, ends the
  // prepared window: it is closed and the one request slot is free again.
  const refusals: Array<[string, (pending: PendingWindow) => Promise<{ error?: { code: number; reason?: string } | undefined }>, string]> = [
    ['a network mismatch', (p) => p.signTransaction(XDR, { networkPassphrase: PUBLIC }), 'network-mismatch'],
    ['a network mismatch (signAuthEntry)', (p) => p.signAuthEntry(XDR, { networkPassphrase: PUBLIC }), 'network-mismatch'],
    ['a transaction that is not base64', (p) => p.signTransaction('not xdr!'), 'invalid-xdr'],
    ['a preimage that is not base64', (p) => p.signAuthEntry('%%%'), 'invalid-xdr'],
    ['a signal already aborted', (p) => p.signTransaction(XDR, { signal: AbortSignal.abort() }), 'aborted'],
    ['a signal already aborted (getAddress)', (p) => p.getAddress({ signal: AbortSignal.abort() }), 'aborted'],
    ['signMessage, which is never supported', (p) => p.signMessage('hello'), 'unsupported-method'],
  ];
  for (const [what, call, reason] of refusals) {
    it(`refused before sending (${what}): closes the window and frees the wallet`, async () => {
      const wallet = testnet();
      const pending = wallet.prepare();
      const popup = win.popup;
      popup.ready();
      expect((await call(pending)).error).toMatchObject({ reason });
      expect(popup.closedBySdk).toBe(true);
      expect(popup.requests).toEqual([]);
      expect(win.listeners.size).toBe(0);
      // The next request is not busy: it opens a new window.
      const answer = wallet.signTransaction(XDR, { address: ADDRESS });
      expect(win.open).toHaveBeenCalledTimes(2);
      win.popup.ready();
      win.popup.respond({ result: { signedTxXdr: XDR, signerAddress: ADDRESS } });
      expect((await answer).signedTxXdr).toBe(XDR);
    });
  }

  it('refused before ready: the window is closed as well', async () => {
    const wallet = testnet();
    const pending = wallet.prepare();
    expect((await pending.signAuthEntry('', { address: ADDRESS })).error).toMatchObject({ reason: 'invalid-xdr' });
    expect(win.popup.closedBySdk).toBe(true);
    // The prepared object's next request opens a new window, like any later request.
    void pending.signTransaction(XDR, { address: ADDRESS });
    expect(win.open).toHaveBeenCalledTimes(2);
  });
});

describe('a wallet on this machine', () => {
  it('is reached at its own origin, and only answers from there count', async () => {
    const wallet = new ManateeWallet({ network: 'testnet', walletUrl: 'http://localhost:5173' });
    const answer = wallet.getAddress();
    expect(win.popup.url).toBe('http://localhost:5173/connect');
    win.popup.ready([1]); // from the testnet origin: ignored
    expect(win.popup.sent).toEqual([]);
    win.popup.say({ protocol: 'stellar-wallet-popup', type: 'ready', versions: [1] }, 'http://localhost:5173');
    expect(win.popup.sent[0]!.targetOrigin).toBe('http://localhost:5173');
    win.popup.say({ protocol: 'stellar-wallet-popup', type: 'response', id: win.popup.requests[0]!.id, result: { address: ADDRESS } }, 'http://localhost:5173');
    expect(await answer).toEqual({ address: ADDRESS });
  });
});
