import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ManateeWallet, type PendingWindow, SDK_VERSION } from '../src/index.js';
import { OPERATIONS_PREFIX, resetOperationsMemory, STORAGE_KEY } from '../src/storage.js';
import { ADDRESS, AUTHORIZATION, FakeWindow, flush, HASH, OTHER, SOURCE, TESTNET_ORIGIN, XDR } from './fake.js';

const TESTNET = 'Test SDF Network ; September 2015';
const PUBLIC = 'Public Global Stellar Network ; September 2015';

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
  expect([...win.store.touched].filter((k) => k !== STORAGE_KEY)).toEqual([]);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const testnet = () => new ManateeWallet({ network: 'testnet' });

/** Connects: getAddress through a window that answers. */
async function connect(wallet: ManateeWallet) {
  const answer = wallet.getAddress();
  win.popup.ready();
  win.popup.respond({ result: { address: ADDRESS } });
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

  it('signTransaction is not offered for a contract account: -5, whatever is asked, and nothing is sent', async () => {
    const wallet = testnet();
    await connect(wallet);
    const error = { code: -5, reason: 'unsupported-method', message: 'Manatee Wallet doesn’t sign transactions. Use submitOperations.' };
    for (const [xdr, opts] of [
      [XDR, undefined],
      [XDR, { address: ADDRESS, networkPassphrase: TESTNET, submit: true }],
      ['not xdr!', { networkPassphrase: PUBLIC, submitUrl: 'https://rpc.example' }],
      [XDR, { signal: AbortSignal.abort() }],
    ] as const) {
      expect(await wallet.signTransaction(xdr, opts), JSON.stringify(opts)).toEqual({ error });
    }
    expect(win.open).toHaveBeenCalledTimes(1);
    // Not a request: another one still can be made at once, and one in flight is not disturbed.
    const entry = wallet.signAuthEntry(XDR, { address: ADDRESS });
    expect((await wallet.signTransaction(XDR)).error).toEqual(error);
    win.popup.ready();
    win.popup.respond({ result: { signedAuthEntry: XDR, signerAddress: ADDRESS } });
    expect(await entry).toEqual({ signedAuthEntry: XDR, signerAddress: ADDRESS });
    expect(win.popups.flatMap((p) => p.requests).map((r) => r.method)).toEqual(['getAddress', 'signAuthEntry']);
  });

  it('a request for another network: -3 network-mismatch', async () => {
    const { error } = await testnet().signAuthEntry(XDR, { networkPassphrase: PUBLIC });
    expect(error).toEqual({ code: -3, reason: 'network-mismatch', message: 'The site asked for Mainnet. This is the Testnet wallet.' });
    expect((await testnet().signAuthEntry(XDR, { networkPassphrase: 'Some other ; network' })).error).toMatchObject({ code: -3, reason: 'network-mismatch' });
    expect(win.open).not.toHaveBeenCalled();
  });

  it('something that is not base64 XDR: -3 invalid-xdr', async () => {
    expect((await testnet().signAuthEntry('not xdr!')).error).toMatchObject({ code: -3, reason: 'invalid-xdr' });
    expect((await testnet().signAuthEntry('')).error).toMatchObject({ code: -3, reason: 'invalid-xdr' });
    expect((await testnet().signAuthEntry(42 as unknown as string)).error).toMatchObject({ code: -3, reason: 'invalid-xdr' });
    expect(win.open).not.toHaveBeenCalled();
  });

  it('options of the wrong type: -3', async () => {
    expect((await testnet().signAuthEntry(XDR, { networkPassphrase: 7 as unknown as string })).error).toMatchObject({ code: -3 });
    expect((await testnet().signAuthEntry(XDR, { address: 7 as unknown as string })).error).toMatchObject({ code: -3 });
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

    // The address alone: anything else, as an older wallet's sourceAccount, is dropped.
    popup.respond({ result: { address: ADDRESS, sourceAccount: SOURCE, extra: 'dropped' } });
    expect(await answer).toEqual({ address: ADDRESS });
    // The SDK leaves the window to the wallet, which closes it itself.
    expect(popup.closedBySdk).toBe(false);
    expect(win.listeners.size).toBe(0);
  });

  it('gives each window its own name and each request its own id', async () => {
    const wallet = testnet();
    await connect(wallet);
    const first = win.popup;
    const second = wallet.signAuthEntry(XDR);
    win.popup.ready();
    win.popup.respond({ result: { signedAuthEntry: XDR, signerAddress: ADDRESS } });
    await second;
    expect(win.popups).toHaveLength(2);
    expect(win.popup.name).not.toBe(first.name);
    expect(win.popup.requests[0]!.id).not.toBe(first.requests[0]!.id);
  });

  it('remembers the address on the site, under one key, until disconnect()', async () => {
    const wallet = testnet();
    await connect(wallet);
    expect(JSON.parse(win.localStorage.items.get(STORAGE_KEY)!)).toEqual({ [TESTNET_ORIGIN]: { address: ADDRESS } });
    expect(await testnet().getAddress()).toEqual({ address: ADDRESS });
    expect(win.open).toHaveBeenCalledTimes(1);
    // A mainnet wallet on the same site has its own entry.
    void new ManateeWallet({ network: 'mainnet' }).getAddress();
    expect(win.open).toHaveBeenCalledTimes(2);

    wallet.disconnect();
    expect(win.localStorage.items.has(STORAGE_KEY)).toBe(false);
    void wallet.getAddress();
    expect(win.open).toHaveBeenCalledTimes(3);
  });

  it('an entry an older SDK left with a sourceAccount: read as its address alone, and written back so', async () => {
    win.localStorage.items.set(
      STORAGE_KEY,
      JSON.stringify({ [TESTNET_ORIGIN]: { address: ADDRESS, sourceAccount: SOURCE }, 'https://app.manateewallet.com': { address: ADDRESS, sourceAccount: 'not even an account' } }),
    );
    expect(await testnet().getAddress()).toEqual({ address: ADDRESS });
    expect(await new ManateeWallet({ network: 'mainnet' }).getAddress()).toEqual({ address: ADDRESS });
    expect(win.open).not.toHaveBeenCalled();
    // The next write rewrites every entry in the new shape.
    const local = new ManateeWallet({ network: 'testnet', walletUrl: 'http://localhost:5173' });
    const answer = local.getAddress();
    win.popup.say({ protocol: 'stellar-wallet-popup', type: 'ready', versions: [1] }, 'http://localhost:5173');
    win.popup.say({ protocol: 'stellar-wallet-popup', type: 'response', id: win.popup.requests[0]!.id, result: { address: ADDRESS } }, 'http://localhost:5173');
    expect(await answer).toEqual({ address: ADDRESS });
    expect(JSON.parse(win.localStorage.items.get(STORAGE_KEY)!)).toEqual({
      [TESTNET_ORIGIN]: { address: ADDRESS },
      'https://app.manateewallet.com': { address: ADDRESS },
      'http://localhost:5173': { address: ADDRESS },
    });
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
    expect(await connect(wallet)).toEqual({ address: ADDRESS });
    wallet.disconnect();
  });

  it('fills in the connected address and the network, and sends the options without the signal', async () => {
    const wallet = testnet();
    await connect(wallet);
    const entry = wallet.signAuthEntry(XDR, { signal: new AbortController().signal });
    win.popup.ready();
    expect(win.popup.requests[0]).toMatchObject({ method: 'signAuthEntry', params: { authEntry: XDR, opts: { networkPassphrase: TESTNET, address: ADDRESS } } });
    expect((win.popup.requests[0]!.params as { opts: object }).opts).toEqual({ networkPassphrase: TESTNET, address: ADDRESS });
    win.popup.respond({ result: { signedAuthEntry: XDR, signerAddress: ADDRESS } });
    expect(await entry).toEqual({ signedAuthEntry: XDR, signerAddress: ADDRESS });
  });

  it('passes the wallet’s error on as sent, with its reason', async () => {
    const answer = testnet().signAuthEntry(XDR);
    win.popup.ready();
    const error = { code: -3, message: 'Calls to the wallet itself can only be made in the wallet.', reason: 'forbidden-invocation', ext: ['wallet'] };
    win.popup.respond({ error: { ...error, extra: 1 } });
    expect(await answer).toEqual({ error });
  });

  it('an error that comes with a result: the error alone', async () => {
    const answer = testnet().signAuthEntry(XDR);
    win.popup.ready();
    const error = { code: -3, message: 'No.', reason: 'expired' };
    win.popup.respond({ error, result: { signedAuthEntry: XDR, signerAddress: ADDRESS } });
    expect(await answer).toEqual({ error });
  });

  it('forgets the address when the wallet says it holds another account', async () => {
    const wallet = testnet();
    await connect(wallet);
    const answer = wallet.signAuthEntry(XDR);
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
      [() => testnet().getAddress(), { result: 'yes' }],
      [() => testnet().getAddress(), {}],
      [() => testnet().getAddress(), { error: { code: 'bad', message: 'x' } }],
      [() => testnet().getAddress(), { error: { code: -1, message: 'x', ext: 'not a list' } }],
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
    const answer = testnet().signAuthEntry(XDR);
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

  it('a signed event for a request other than submitOperations is ignored, whatever its shape: nothing is kept or acknowledged', async () => {
    const answer = testnet().signAuthEntry(XDR, { address: ADDRESS });
    win.popup.ready();
    win.popup.signed({ signedTxXdr: XDR, txHash: HASH });
    win.popup.signed({ txHash: HASH, hashes: [HASH], firstLedger: 1000, maxLedger: 1060, authorization: AUTHORIZATION });
    expect(win.popup.acks).toEqual([]);
    win.popup.closing();
    expect((await answer).error).toMatchObject({ code: -4, reason: 'popup-closed' });
  });
});

describe('aborting', () => {
  it('an aborted signal: -1 aborted, and no window', async () => {
    const controller = new AbortController();
    controller.abort();
    const wallet = testnet();
    expect((await wallet.getAddress({ signal: controller.signal })).error).toMatchObject({ code: -1, reason: 'aborted' });
    expect((await wallet.signAuthEntry(XDR, { signal: controller.signal })).error).toMatchObject({ code: -1, reason: 'aborted' });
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
});

describe('one request at a time', () => {
  it('a second request while one is open: -3 busy, no second window', async () => {
    const wallet = testnet();
    const first = wallet.getAddress();
    expect((await wallet.signAuthEntry(XDR)).error).toMatchObject({ code: -3, reason: 'busy' });
    expect(win.open).toHaveBeenCalledTimes(1);
    win.popup.ready();
    win.popup.respond({ result: { address: ADDRESS } });
    await first;
    // Free again.
    void wallet.signAuthEntry(XDR);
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
    const answer = pending.signAuthEntry(XDR, { address: ADDRESS });
    expect(win.open).toHaveBeenCalledTimes(1);
    expect(win.popup.requests).toHaveLength(1);
    win.popup.respond({ result: { signedAuthEntry: XDR, signerAddress: ADDRESS } });
    expect(await answer).toEqual({ signedAuthEntry: XDR, signerAddress: ADDRESS });
    // The window served its request; the next one opens a new window.
    void pending.signAuthEntry(XDR);
    expect(win.open).toHaveBeenCalledTimes(2);
  });

  it('holds the one request slot until it is used or closed', async () => {
    const wallet = testnet();
    const pending = wallet.prepare();
    expect((await wallet.getAddress()).error).toMatchObject({ reason: 'busy' });
    const busy = wallet.prepare();
    expect((await busy.signAuthEntry(XDR)).error).toMatchObject({ reason: 'busy' });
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
    expect((await pending.signAuthEntry(XDR)).error).toMatchObject({ code: -4, reason: 'popup-closed' });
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
    ['a network mismatch', (p) => p.signAuthEntry(XDR, { networkPassphrase: PUBLIC }), 'network-mismatch'],
    ['a preimage that is not base64', (p) => p.signAuthEntry('%%%'), 'invalid-xdr'],
    ['a signal already aborted', (p) => p.signAuthEntry(XDR, { signal: AbortSignal.abort() }), 'aborted'],
    ['a signal already aborted (getAddress)', (p) => p.getAddress({ signal: AbortSignal.abort() }), 'aborted'],
    ['signMessage, which is never supported', (p) => p.signMessage('hello'), 'unsupported-method'],
    ['signTransaction, which is not offered', (p) => p.signTransaction(XDR, { address: ADDRESS }), 'unsupported-method'],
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
      const answer = wallet.signAuthEntry(XDR, { address: ADDRESS });
      expect(win.open).toHaveBeenCalledTimes(2);
      win.popup.ready();
      win.popup.respond({ result: { signedAuthEntry: XDR, signerAddress: ADDRESS } });
      expect((await answer).signedAuthEntry).toBe(XDR);
    });
  }

  it('refused before ready: the window is closed as well', async () => {
    const wallet = testnet();
    const pending = wallet.prepare();
    expect((await pending.signAuthEntry('', { address: ADDRESS })).error).toMatchObject({ reason: 'invalid-xdr' });
    expect(win.popup.closedBySdk).toBe(true);
    // The prepared object's next request opens a new window, like any later request.
    void pending.signAuthEntry(XDR, { address: ADDRESS });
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


// ---------- submitOperations and getOperationsStatus (from the SEP-43 pull request) ----------

/** Base64 XDR standing in for an Operation: the SDK only checks that it is base64. */
const OPERATION = 'AAAAAAAAABgAAAAA';
const HASH2 = 'cd'.repeat(32);
const HASH3 = 'ef'.repeat(32);
const HASH4 = '12'.repeat(32);
const DAY = 24 * 60 * 60 * 1000;
const MAINNET_ORIGIN = 'https://app.manateewallet.com';

/** The nonce key of an account (G...) address's nonce 7001: 60 bytes, its ScAddress 40. */
const ACCOUNT_NONCE_KEY = 'AAAABgAAAAAAAAAAQEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaW1xdXl8AAAAVAAAAAAAAG1kAAAAA';
/** Authorization entries (SorobanAuthorizationEntry XDR, made with stellar-sdk) for nonce 7001: the contract's and the account's, valid through 1060, and the contract's valid through 1061. */
const CONTRACT_ENTRY = 'AAAAAQAAAAEBAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4fIAAAAAAAABtZAAAEJAAAAAEAAAAAAAAAAQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJAAAACHRyYW5zZmVyAAAAAAAAAAA=';
const ACCOUNT_ENTRY = 'AAAAAQAAAAAAAAAAQEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaW1xdXl8AAAAAAAAbWQAABCQAAAABAAAAAAAAAAEJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQAAAAh0cmFuc2ZlcgAAAAAAAAAA';
/** The contract's nonce key with one byte changed. */
const changed = (key: string, at: number, value: number) => {
  const bytes = Buffer.from(key, 'base64');
  bytes[at] = value;
  return bytes.toString('base64');
};
const CONTRACT_ENTRY_1061 = changed(CONTRACT_ENTRY, 51, 0x25);
/** Nonce keys that are not the key of a nonce entry: the SDK could not tell what to look for in an envelope. */
const MALFORMED_KEYS = [
  Buffer.from(AUTHORIZATION.nonceKey, 'base64').subarray(0, 52).toString('base64'),
  Buffer.concat([Buffer.from(AUTHORIZATION.nonceKey, 'base64'), Buffer.alloc(4)]).toString('base64'),
  changed(AUTHORIZATION.nonceKey, 3, 7), // not CONTRACT_DATA
  changed(AUTHORIZATION.nonceKey, 7, 0), // a contract's length, an account's type
  changed(AUTHORIZATION.nonceKey, 43, 0x14), // not LEDGER_KEY_NONCE
  changed(AUTHORIZATION.nonceKey, 55, 1), // persistent
  changed(ACCOUNT_NONCE_KEY, 7, 1), // an account's length, a contract's type
  changed(ACCOUNT_NONCE_KEY, 11, 1), // not an ed25519 key
  'AAAA',
  '%%%',
];

/** The key of one record: the prefix, the wallet site, a colon, the id. */
const keyOf = (id: string, origin = TESTNET_ORIGIN) => `${OPERATIONS_PREFIX}${origin}:${id}`;

/** The records kept for the testnet wallet, by id, as stored. */
function kept(): Record<string, Record<string, unknown>> {
  const prefix = keyOf('');
  const out: Record<string, Record<string, unknown>> = {};
  for (const [key, value] of win.store.items) if (key.startsWith(prefix)) out[key.slice(prefix.length)] = JSON.parse(value);
  return out;
}

/** Every key the records are under, for every wallet site. */
const recordKeys = () => [...win.store.items.keys()].filter((k) => k.startsWith(OPERATIONS_PREFIX));

/** A record put in storage directly, as an earlier page would have left it. */
function keep(id: string, record: Record<string, unknown>, origin = TESTNET_ORIGIN) {
  win.store.items.set(keyOf(id, origin), JSON.stringify({ hashes: [HASH], firstLedger: 1000, maxLedger: 1060, createdAt: Date.now(), ...record }));
}

/** These tests use the records' keys; every other test checks that nothing else touches them. */
function untouch() {
  for (const key of [...win.store.touched]) if (key.startsWith(OPERATIONS_PREFIX)) win.store.touched.delete(key);
}

describe('submitOperations', () => {
  beforeEach(() => resetOperationsMemory());
  afterEach(untouch);

  it('sends the operations with a requestId it made, keeps what is handed over, then acknowledges it, and answers with the requestId', async () => {
    const wallet = testnet();
    await connect(wallet);
    const answer = wallet.submitOperations([OPERATION], { memo: 'AAAAAA==', preconditions: 'AAAAAQ==' });
    const popup = win.popup;
    popup.ready();
    const request = popup.requests[0]!;
    expect(request).toMatchObject({
      method: 'submitOperations',
      params: { operations: [OPERATION], opts: { networkPassphrase: TESTNET, address: ADDRESS, memo: 'AAAAAA==', preconditions: 'AAAAAQ==', requestId: expect.stringMatching(/^[0-9a-f]{32}$/) } },
    });
    const id = (request.params as { opts: { requestId: string } }).opts.requestId;
    // The wire's name: requestId, never id.
    expect((request.params as { opts: object }).opts).not.toHaveProperty('id');

    // The record is in storage at the moment the ack goes out.
    let storedAtAck: unknown;
    const post = popup.postMessage.bind(popup);
    popup.postMessage = (message: unknown, origin: string) => {
      if ((message as { type?: string }).type === 'ack') storedAtAck = kept()[id];
      post(message, origin);
    };
    popup.handOver({ txHash: HASH, hashes: [HASH, HASH2], firstLedger: 500, maxLedger: 560 });
    expect(popup.acks).toEqual([{ protocol: 'stellar-wallet-popup', type: 'ack', id: request.id, txHash: HASH }]);
    expect(storedAtAck).toEqual({ hashes: [HASH, HASH2], firstLedger: 500, maxLedger: 560, authorization: AUTHORIZATION, createdAt: Date.now() });
    // Under a key of its own.
    expect(recordKeys()).toEqual([keyOf(id)]);

    popup.respond({ result: { requestId: id } });
    expect(await answer).toEqual({ requestId: id });
    // The address keeps its own key and shape.
    expect(JSON.parse(win.localStorage.items.get(STORAGE_KEY)!)).toEqual({ [TESTNET_ORIGIN]: { address: ADDRESS } });
  });

  it('the hand-over has no envelope: one without signedTxXdr is acknowledged, and a signedTxXdr in it is ignored and never kept', async () => {
    const answer = testnet().submitOperations([OPERATION], { requestId: 'order-17', address: ADDRESS });
    const popup = win.popup;
    popup.ready();
    popup.signed({ txHash: HASH, hashes: [HASH], firstLedger: 1000, maxLedger: 1060, authorization: AUTHORIZATION });
    expect(popup.acks).toHaveLength(1);
    popup.signed({ signedTxXdr: XDR, txHash: HASH2, hashes: [HASH2, HASH], firstLedger: 1000, maxLedger: 1060, authorization: AUTHORIZATION });
    expect(popup.acks).toHaveLength(2);
    expect(kept()['order-17']).not.toHaveProperty('signedTxXdr');
    expect(win.store.items.get(keyOf('order-17'))).not.toContain(XDR);
    // Gone after an acknowledgement, the window leaves the requestId as the answer.
    popup.closing();
    expect(await answer).toEqual({ requestId: 'order-17' });
  });

  it('a hand-over without authorization (the call needs only the fee) is kept without one', async () => {
    const answer = testnet().submitOperations([OPERATION], { requestId: 'order-17', address: ADDRESS });
    win.popup.ready();
    win.popup.signed({ txHash: HASH, hashes: [HASH], firstLedger: 1000, maxLedger: 1060 });
    expect(win.popup.acks).toHaveLength(1);
    expect(kept()['order-17']).toEqual({ hashes: [HASH], firstLedger: 1000, maxLedger: 1060, createdAt: Date.now() });
    win.popup.respond({ result: { requestId: 'order-17' } });
    expect(await answer).toEqual({ requestId: 'order-17' });
  });

  it('sends the site’s own requestId and answers with it', async () => {
    const answer = testnet().submitOperations([OPERATION], { requestId: 'order-17', address: ADDRESS });
    win.popup.ready();
    expect(win.popup.requests[0]).toMatchObject({ params: { opts: { requestId: 'order-17' } } });
    win.popup.handOver();
    win.popup.respond({ result: { requestId: 'order-17' } });
    expect(await answer).toEqual({ requestId: 'order-17' });
    expect(kept()['order-17']).toMatchObject({ hashes: [HASH] });
  });

  it('a requestId still remembered: -3 duplicate-request-id, without a window', async () => {
    keep('order-17', {});
    const { error } = await testnet().submitOperations([OPERATION], { requestId: 'order-17' });
    expect(error).toMatchObject({ code: -3, reason: 'duplicate-request-id' });
    expect(win.open).not.toHaveBeenCalled();
    // Another wallet site's record does not count.
    keep('order-18', {}, MAINNET_ORIGIN);
    void testnet().submitOperations([OPERATION], { requestId: 'order-18' });
    expect(win.open).toHaveBeenCalledTimes(1);
  });

  it('a requestId the SDK cannot use, operations that are not base64, a memo that is not base64, another network: -3, without a window', async () => {
    const wallet = testnet();
    for (const [operations, opts, reason] of [
      [[], {}, 'invalid-xdr'],
      ['AAAA', {}, 'invalid-xdr'],
      [[OPERATION, 'not xdr!'], {}, 'invalid-xdr'],
      [[OPERATION], { memo: '%%%' }, 'invalid-xdr'],
      [[OPERATION], { preconditions: '' }, 'invalid-xdr'],
      [[OPERATION], { memo: 7 }, undefined],
      [[OPERATION], { requestId: '' }, undefined],
      [[OPERATION], { requestId: 'x'.repeat(129) }, undefined],
      [[OPERATION], { requestId: 42 }, undefined],
      [[OPERATION], { networkPassphrase: PUBLIC }, 'network-mismatch'],
    ] as Array<[string[], Record<string, unknown>, string | undefined]>) {
      const { error } = await wallet.submitOperations(operations, opts);
      expect(error, JSON.stringify([operations, opts])).toMatchObject({ code: -3 });
      expect(error?.reason).toBe(reason);
    }
    expect(win.open).not.toHaveBeenCalled();
    // 128 characters is still an id.
    void wallet.submitOperations([OPERATION], { requestId: 'x'.repeat(128) });
    expect(win.open).toHaveBeenCalledTimes(1);
  });

  it('a hand-over it cannot read is not acknowledged, and nothing is kept', async () => {
    const answer = testnet().submitOperations([OPERATION], { address: ADDRESS });
    const popup = win.popup;
    popup.ready();
    const seventeen = Array.from({ length: 17 }, (_, i) => i.toString(16).padStart(2, '0').repeat(32));
    for (const data of [
      { hashes: undefined },
      { hashes: [] },
      { hashes: 'ab'.repeat(32) },
      { hashes: ['AB'.repeat(32)] },
      { hashes: [HASH2] },
      { hashes: [HASH, 'short'] },
      { txHash: seventeen[0], hashes: seventeen },
      { firstLedger: undefined },
      { maxLedger: undefined },
      { firstLedger: 0 },
      { firstLedger: 1.5 },
      { firstLedger: '1000' },
      { firstLedger: 1060, maxLedger: 1060 },
      { firstLedger: 1061, maxLedger: 1060 },
      { maxLedger: -1 },
      { txHash: 'short', hashes: ['short'] },
      { authorization: null },
      { authorization: {} },
      { authorization: 'yes' },
      { authorization: { ...AUTHORIZATION, nonceKey: '%%%' } },
      { authorization: { ...AUTHORIZATION, nonceKey: undefined } },
      { authorization: { ...AUTHORIZATION, expirationLedger: 0 } },
      { authorization: { ...AUTHORIZATION, expirationLedger: '1060' } },
      { authorization: { ...AUTHORIZATION, conclusiveUntilLedger: 0 } },
      { authorization: { ...AUTHORIZATION, conclusiveUntilLedger: 1719.5 } },
      { authorization: { ...AUTHORIZATION, conclusiveUntilLedger: '1719' } },
      { authorization: { ...AUTHORIZATION, conclusiveUntilLedger: undefined } },
      // A nonce key that is not the key of a nonce entry.
      ...MALFORMED_KEYS.map((nonceKey) => ({ authorization: { ...AUTHORIZATION, nonceKey } })),
    ]) {
      popup.handOver(data as Record<string, unknown>);
    }
    // For another request.
    popup.handOver({}, 'f'.repeat(32));
    expect(popup.acks).toEqual([]);
    expect(recordKeys()).toEqual([]);
    popup.closing();
    expect((await answer).error).toMatchObject({ code: -4, reason: 'popup-closed' });
  });

  it('the limits of the hand-over: 16 hashes; a nonce key of a contract or of an account; unknown fields stripped', async () => {
    const sixteen = Array.from({ length: 16 }, (_, i) => i.toString(16).padStart(2, '0').repeat(32));
    for (const [n, data] of [
      { txHash: sixteen[0]!, hashes: sixteen },
      { authorization: { ...AUTHORIZATION, conclusiveUntilLedger: 1 } },
      { authorization: { ...AUTHORIZATION, nonceKey: ACCOUNT_NONCE_KEY } },
      { authorization: { ...AUTHORIZATION, match: 'ab'.repeat(48), nonceLedgers: 720 } },
    ].entries()) {
      const answer = testnet().submitOperations([OPERATION], { requestId: `order-${n}`, address: ADDRESS });
      win.popup.ready();
      win.popup.handOver(data);
      expect(win.popup.acks, JSON.stringify(data)).toHaveLength(1);
      if ('authorization' in data) expect(Object.keys(kept()[`order-${n}`]!.authorization as object)).toEqual(['nonceKey', 'expirationLedger', 'conclusiveUntilLedger']);
      win.popup.respond({ result: { requestId: `order-${n}` } });
      await answer;
    }
  });

  it('a record another request left under the same requestId is not overwritten, and not acknowledged', async () => {
    const answer = testnet().submitOperations([OPERATION], { requestId: 'order-17' });
    win.popup.ready();
    // Another tab of the site, meanwhile.
    keep('order-17', { hashes: [HASH3] });
    win.popup.handOver();
    expect(win.popup.acks).toEqual([]);
    expect(kept()['order-17']).toMatchObject({ hashes: [HASH3] });
    win.popup.closing();
    expect((await answer).error).toMatchObject({ reason: 'popup-closed' });
  });

  describe('a rebuilt envelope of the same request', () => {
    /** The request, with its first envelope kept and acknowledged. */
    function first() {
      const answer = testnet().submitOperations([OPERATION], { requestId: 'order-17' });
      win.popup.ready();
      win.popup.handOver();
      expect(win.popup.acks).toHaveLength(1);
      return answer;
    }

    it('replaces the request’s record, keeps its time, and is acknowledged too', async () => {
      const answer = first();
      const createdAt = Date.now();
      await vi.advanceTimersByTimeAsync(3_000);
      win.popup.handOver({ txHash: HASH2, hashes: [HASH2, HASH], firstLedger: 1010, maxLedger: 1070 });
      expect(win.popup.acks.map((a) => a.txHash)).toEqual([HASH, HASH2]);
      expect(kept()['order-17']).toEqual({ hashes: [HASH2, HASH], firstLedger: 1010, maxLedger: 1070, authorization: AUTHORIZATION, createdAt });
      win.popup.respond({ result: { requestId: 'order-17' } });
      expect(await answer).toEqual({ requestId: 'order-17' });
    });

    it('that drops a hash kept before is not acknowledged, and the record stays', async () => {
      const answer = first();
      const before = kept()['order-17'];
      win.popup.handOver({ txHash: HASH2, hashes: [HASH2] });
      win.popup.handOver({ txHash: HASH2, hashes: [HASH2, HASH3] });
      expect(win.popup.acks).toHaveLength(1);
      expect(kept()['order-17']).toEqual(before);
      win.popup.closing();
      // The first was acknowledged, so it may have been sent.
      expect(await answer).toEqual({ requestId: 'order-17' });
    });

    it('with another authorization, or none, is not acknowledged', async () => {
      const answer = first();
      const before = kept()['order-17'];
      for (const authorization of [
        { ...AUTHORIZATION, expirationLedger: 1070 },
        { ...AUTHORIZATION, nonceKey: ACCOUNT_NONCE_KEY },
        { ...AUTHORIZATION, conclusiveUntilLedger: 1720 },
        undefined,
      ]) {
        win.popup.handOver({ txHash: HASH2, hashes: [HASH2, HASH], authorization });
      }
      expect(win.popup.acks).toHaveLength(1);
      expect(kept()['order-17']).toEqual(before);
      win.popup.respond({ result: { requestId: 'order-17' } });
      expect(await answer).toEqual({ requestId: 'order-17' });
    });

    it('over a record that already has a final status is not acknowledged', async () => {
      const answer = first();
      const record = kept()['order-17']!;
      win.store.items.set(keyOf('order-17'), JSON.stringify({ ...record, status: 'failed' }));
      win.popup.handOver({ txHash: HASH2, hashes: [HASH2, HASH] });
      expect(win.popup.acks).toHaveLength(1);
      expect(kept()['order-17']).toMatchObject({ status: 'failed', hashes: [HASH] });
      win.popup.closing();
      await answer;
    });
  });

  describe('after an acknowledgement, the call ends with the requestId', () => {
    /** The request, acknowledged; the answer still to come. */
    function acknowledged(signal?: AbortSignal) {
      const answer = testnet().submitOperations([OPERATION], { requestId: 'order-17', address: ADDRESS, ...(signal ? { signal } : {}) });
      win.popup.ready();
      win.popup.handOver();
      expect(win.popup.acks).toHaveLength(1);
      return answer;
    }

    it('the window closes (closing)', async () => {
      const answer = acknowledged();
      win.popup.closing();
      expect(await answer).toEqual({ requestId: 'order-17' });
      expect(kept()['order-17']).toBeDefined();
    });

    it('the window closes (seen by the closed check)', async () => {
      const answer = acknowledged();
      win.popup.shut();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await answer).toEqual({ requestId: 'order-17' });
    });

    it('the window reloads', async () => {
      const answer = acknowledged();
      win.popup.ready();
      expect(await answer).toEqual({ requestId: 'order-17' });
      expect(win.popup.requests).toHaveLength(1);
    });

    it('the request is aborted: no cancel, and the window stays to send it', async () => {
      const controller = new AbortController();
      const answer = acknowledged(controller.signal);
      controller.abort();
      expect(await answer).toEqual({ requestId: 'order-17' });
      expect(win.popup.sent.filter((s) => s.message.type === 'cancel')).toEqual([]);
      expect(win.popup.closedBySdk).toBe(false);
    });

    it('an answer it cannot read', async () => {
      for (const body of [{}, { error: { code: 'bad', message: 'x' } }, { result: { requestId: 'another' } }, { result: 'yes' }]) {
        win.store.items.delete(keyOf('order-17'));
        const answer = acknowledged();
        win.popup.respond(body);
        expect(await answer, JSON.stringify(body)).toEqual({ requestId: 'order-17' });
      }
    });

    it('but an error from the wallet removes the record and is the answer', async () => {
      const answer = acknowledged();
      const error = { code: -2, message: 'The network refused the transaction.', reason: 'submission-failed', ext: ['txBadSeq'] };
      win.popup.respond({ error });
      expect(await answer).toEqual({ error });
      expect(kept()['order-17']).toBeUndefined();
      // The id can be used again.
      void testnet().submitOperations([OPERATION], { requestId: 'order-17' });
      expect(win.open).toHaveBeenCalledTimes(2);
    });

    it('so does site-unreachable for a rebuilt envelope that could not be handed over', async () => {
      const answer = acknowledged();
      const error = { code: -1, message: 'The site did not answer, so nothing was sent.', reason: 'site-unreachable' };
      win.popup.respond({ error });
      expect(await answer).toEqual({ error });
      expect(kept()['order-17']).toBeUndefined();
    });

    it('an error removes only the request’s own record, not another’s left under the requestId since', async () => {
      const answer = acknowledged();
      keep('order-17', { hashes: [HASH3], createdAt: Date.now() + 1 });
      win.popup.respond({ error: { code: -2, message: 'Refused.', reason: 'submission-failed' } });
      await answer;
      expect(kept()['order-17']).toMatchObject({ hashes: [HASH3] });
    });
  });

  describe('before any acknowledgement, the errors as for the other requests, and no record', () => {
    it('closed: -4 popup-closed', async () => {
      const answer = testnet().submitOperations([OPERATION], { requestId: 'order-17' });
      win.popup.ready();
      win.popup.closing();
      expect((await answer).error).toMatchObject({ code: -4, reason: 'popup-closed' });
      expect(kept()['order-17']).toBeUndefined();
    });

    it('aborted: cancel sent, the window closed, -1 aborted', async () => {
      const controller = new AbortController();
      const answer = testnet().submitOperations([OPERATION], { signal: controller.signal });
      const popup = win.popup;
      popup.ready();
      controller.abort();
      expect((await answer).error).toMatchObject({ code: -1, reason: 'aborted' });
      expect(popup.sent.at(-1)!.message).toMatchObject({ type: 'cancel', id: popup.requests[0]!.id });
      expect(popup.closedBySdk).toBe(true);
    });

    it('the person declines: the wallet’s error', async () => {
      const answer = testnet().submitOperations([OPERATION]);
      win.popup.ready();
      win.popup.respond({ error: { code: -4, message: 'Declined.', reason: 'user-rejected' } });
      expect((await answer).error).toMatchObject({ code: -4, reason: 'user-rejected' });
    });

    it('a result without anything handed over: -1 wallet-violation', async () => {
      const answer = testnet().submitOperations([OPERATION], { requestId: 'order-17' });
      win.popup.ready();
      win.popup.respond({ result: { requestId: 'order-17' } });
      expect((await answer).error).toMatchObject({ code: -1, reason: 'wallet-violation' });
    });
  });

  describe('through prepare()', () => {
    it('goes through the prepared window', async () => {
      const pending = testnet().prepare();
      win.popup.ready();
      const answer = pending.submitOperations([OPERATION], { requestId: 'order-17' });
      expect(win.open).toHaveBeenCalledTimes(1);
      expect(win.popup.requests[0]).toMatchObject({ method: 'submitOperations' });
      win.popup.handOver();
      win.popup.respond({ result: { requestId: 'order-17' } });
      expect(await answer).toEqual({ requestId: 'order-17' });
    });

    for (const [what, call, reason] of [
      ['a duplicate id', (p: PendingWindow) => p.submitOperations([OPERATION], { requestId: 'order-17' }), 'duplicate-request-id'],
      ['operations that are not base64', (p: PendingWindow) => p.submitOperations(['%%%']), 'invalid-xdr'],
      ['a network mismatch', (p: PendingWindow) => p.submitOperations([OPERATION], { networkPassphrase: PUBLIC }), 'network-mismatch'],
      ['a signal already aborted', (p: PendingWindow) => p.submitOperations([OPERATION], { signal: AbortSignal.abort() }), 'aborted'],
    ] as const) {
      it(`refused before sending (${what}): closes the window and frees the wallet`, async () => {
        keep('order-17', {});
        const wallet = testnet();
        const pending = wallet.prepare();
        const popup = win.popup;
        popup.ready();
        expect((await call(pending)).error).toMatchObject({ reason });
        expect(popup.closedBySdk).toBe(true);
        expect(popup.requests).toEqual([]);
        void wallet.getAddress();
        expect(win.open).toHaveBeenCalledTimes(2);
      });
    }

    it('getOperationsStatus leaves the prepared window alone', async () => {
      const pending = testnet().prepare();
      win.popup.ready();
      expect((await pending.getOperationsStatus('nothing')).error).toMatchObject({ code: -6 });
      expect(win.popup.closedBySdk).toBe(false);
      const answer = pending.getAddress();
      expect(win.popup.requests).toHaveLength(1);
      win.popup.respond({ result: { address: ADDRESS } });
      expect(await answer).toEqual({ address: ADDRESS });
    });
  });

  describe('what is kept', () => {
    /** One submitOperations, handed over and answered. */
    async function submitted(id: string, wallet = testnet()) {
      const answer = wallet.submitOperations([OPERATION], { requestId: id });
      win.popup.ready();
      win.popup.handOver();
      win.popup.respond({ result: { requestId: id } });
      return answer;
    }

    it('one key per record, never shared: by wallet site and requestId', async () => {
      // The mainnet wallet's record of the same id, left by an earlier page.
      keep('order-17', { hashes: [HASH3] }, MAINNET_ORIGIN);
      await submitted('order-17');
      await submitted('order-18');
      await submitted('a:b');
      expect(recordKeys().sort()).toEqual([keyOf('a:b'), keyOf('order-17'), keyOf('order-18'), keyOf('order-17', MAINNET_ORIGIN)].sort());
      expect(recordKeys()).toContain('manatee-wallet-sdk-operations:https://testnet.manateewallet.com:order-17');
      for (const id of ['order-17', 'order-18', 'a:b']) expect(kept()[id]).toMatchObject({ hashes: [HASH], authorization: AUTHORIZATION });
      expect(JSON.parse(win.store.items.get(keyOf('order-17', MAINNET_ORIGIN))!)).toMatchObject({ hashes: [HASH3] });
      // Each is its own: one going leaves the others.
      win.store.items.delete(keyOf('order-17'));
      expect((await testnet().getOperationsStatus('order-17')).error).toMatchObject({ code: -6 });
      expect((await testnet().submitOperations([OPERATION], { requestId: 'order-18' })).error).toMatchObject({ reason: 'duplicate-request-id' });
      expect((await new ManateeWallet({ network: 'mainnet' }).submitOperations([OPERATION], { requestId: 'order-17' })).error).toMatchObject({ reason: 'duplicate-request-id' });
    });

    it('past 50 records per wallet site, none without a final status is removed for the count', async () => {
      for (let i = 0; i < 50; i++) keep(`old-${i}`, { createdAt: Date.now() - (50 - i) * 1000 });
      await submitted('new');
      const ids = Object.keys(kept());
      expect(ids).toHaveLength(51);
      expect(ids).toContain('new');
      expect(ids).toContain('old-0');
    });

    it('past 50, those with a final status go, oldest first, and only those', async () => {
      for (let i = 0; i < 50; i++) keep(`old-${i}`, { createdAt: Date.now() - (50 - i) * 1000 });
      keep('old-30', { createdAt: Date.now() - 20_000, status: 'failed' });
      keep('old-40', { createdAt: Date.now() - 10_000, status: 'success', txHash: HASH });
      await submitted('new-1');
      expect(Object.keys(kept())).not.toContain('old-30');
      expect(Object.keys(kept())).toContain('old-40');
      expect(Object.keys(kept())).toContain('old-0');
      await submitted('new-2');
      expect(Object.keys(kept())).not.toContain('old-40');
      expect(Object.keys(kept())).toContain('old-0');
      expect(Object.keys(kept())).toHaveLength(50);
      await submitted('new-3');
      expect(Object.keys(kept())).toContain('old-0');
      expect(Object.keys(kept())).toHaveLength(51);
      // Another wallet site's records are not counted, nor touched.
      keep('other', { status: 'failed', createdAt: Date.now() - 60_000 }, MAINNET_ORIGIN);
      await submitted('new-4');
      expect(recordKeys()).toContain(keyOf('other', MAINNET_ORIGIN));
    });

    it('none older than 7 days: a record past that is unknown, its requestId free again, and it goes when a record is written', async () => {
      keep('order-17', { createdAt: Date.now() - 7 * DAY - 1 });
      keep('order-18', { createdAt: Date.now() - 7 * DAY + 60_000 });
      expect((await testnet().getOperationsStatus('order-17')).error).toMatchObject({ code: -6, reason: 'unknown-request-id' });
      expect((await testnet().submitOperations([OPERATION], { requestId: 'order-18' })).error).toMatchObject({ reason: 'duplicate-request-id' });
      keep('older', { createdAt: Date.now() - 8 * DAY }, MAINNET_ORIGIN);
      await submitted('order-17');
      expect(kept()['order-17']).toMatchObject({ createdAt: Date.now() });
      expect(kept()['order-18']).toBeDefined();
      expect(recordKeys()).not.toContain(keyOf('older', MAINNET_ORIGIN));
    });

    it('disconnect() keeps them', async () => {
      const wallet = testnet();
      await connect(wallet);
      keep('order-17', {});
      wallet.disconnect();
      expect(win.localStorage.items.has(STORAGE_KEY)).toBe(false);
      expect(kept()['order-17']).toBeDefined();
    });

    it('storage full: the record is not kept anywhere, nothing is acknowledged, so the wallet sends nothing', async () => {
      win.store.full = true;
      const wallet = testnet();
      const answer = wallet.submitOperations([OPERATION], { requestId: 'order-17' });
      win.popup.ready();
      win.popup.handOver();
      expect(win.popup.acks).toEqual([]);
      expect(recordKeys()).toEqual([]);
      win.popup.respond({ error: { code: -1, message: 'The site did not answer, so nothing was sent.', reason: 'site-unreachable' } });
      expect((await answer).error).toMatchObject({ reason: 'site-unreachable' });
      // Not in memory either.
      expect((await wallet.getOperationsStatus('order-17')).error).toMatchObject({ code: -6 });
    });

    it('storage that refuses everything: the same, nothing acknowledged', async () => {
      win.store.throwing = true;
      const answer = testnet().submitOperations([OPERATION], { requestId: 'order-17' });
      win.popup.ready();
      win.popup.handOver();
      expect(win.popup.acks).toEqual([]);
      win.popup.closing();
      expect((await answer).error).toMatchObject({ reason: 'popup-closed' });
    });

    it('a page without localStorage at all: in memory for the life of the page', async () => {
      win.noStorage = true;
      const wallet = testnet();
      const answer = wallet.submitOperations([OPERATION], { requestId: 'order-17' });
      win.popup.ready();
      win.popup.handOver();
      expect(win.popup.acks).toHaveLength(1);
      win.popup.respond({ result: { requestId: 'order-17' } });
      expect(await answer).toEqual({ requestId: 'order-17' });
      // Known, through another instance on the same page.
      expect((await testnet().submitOperations([OPERATION], { requestId: 'order-17' })).error).toMatchObject({ reason: 'duplicate-request-id' });
      fakeRpc({ [HASH]: found('SUCCESS') });
      expect(await wallet.getOperationsStatus('order-17')).toEqual({ status: 'success', txHash: HASH });
      // Kept with its status, still in memory.
      vi.stubGlobal('fetch', vi.fn());
      expect(await wallet.getOperationsStatus('order-17')).toEqual({ status: 'success', txHash: HASH });
      win.noStorage = false;
      expect(recordKeys()).toEqual([]);
    });

    it('ignores records it cannot read', async () => {
      win.store.items.set(keyOf('order-17'), '{not json');
      expect((await testnet().getOperationsStatus('order-17')).error).toMatchObject({ code: -6 });
      for (const record of [
        { hashes: [] },
        { hashes: ['short'] },
        { hashes: Array.from({ length: 17 }, () => HASH) },
        { firstLedger: 1060 },
        { createdAt: 'yesterday' },
        { txHash: HASH },
        { status: 'done', txHash: HASH },
        { authorization: { ...AUTHORIZATION, nonceKey: MALFORMED_KEYS[0] } },
        { authorization: { ...AUTHORIZATION, conclusiveUntilLedger: 0 } },
        { authorization: null },
      ]) {
        keep('order-17', record);
        expect((await testnet().getOperationsStatus('order-17')).error, JSON.stringify(record)).toMatchObject({ code: -6 });
      }
    });

    it('a requestId named like a property of every object is a requestId like any other', async () => {
      await submitted('__proto__');
      expect((await testnet().submitOperations([OPERATION], { requestId: '__proto__' })).error).toMatchObject({ reason: 'duplicate-request-id' });
      expect((await testnet().getOperationsStatus('constructor')).error).toMatchObject({ code: -6 });
    });
  });
});

/** A fake RPC answer: the result, or a function given the request's init and params that returns the HTTP answer. */
type RpcAnswer = Record<string, unknown> | ((init: RequestInit, params: Record<string, unknown>) => Promise<unknown>);

/** An HTTP answer carrying a JSON-RPC result. */
const reply = (result: unknown, id = 1) => ({ ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id, result }) });

/** A fake RPC: getTransaction answers per hash; getLedgerEntries and getTransactions under their names. */
function fakeRpc(answers: Record<string, RpcAnswer>) {
  const rpc = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    const name = body.method === 'getTransaction' ? body.params.hash : body.method;
    const answer = answers[name];
    if (typeof answer === 'function') return answer(init, body.params);
    if (answer === undefined) throw new Error(`no answer for ${name} at ${url}`);
    return reply(answer, body.id);
  });
  vi.stubGlobal('fetch', rpc);
  return rpc;
}

/** What the fake RPC was asked: method and params, in order. */
const asked = (rpc: ReturnType<typeof fakeRpc>) => rpc.mock.calls.map(([, init]) => JSON.parse(init.body as string)).map((b) => [b.method, b.params]);

const found = (status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND', latestLedger = 1010, oldestLedger = 900, ledger = 1005) => ({ status, latestLedger, oldestLedger, ledger });

describe('getOperationsStatus', () => {
  beforeEach(() => resetOperationsMemory());
  afterEach(untouch);

  it('asks the testnet RPC getTransaction for each hash, over plain fetch, and never opens a window', async () => {
    keep('order-17', { hashes: [HASH, HASH2] });
    const rpc = fakeRpc({ [HASH]: found('NOT_FOUND'), [HASH2]: found('NOT_FOUND') });
    expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'pending' });
    expect(rpc).toHaveBeenCalledTimes(2);
    const [url, init] = rpc.mock.calls[0]!;
    expect(url).toBe('https://soroban-testnet.stellar.org');
    expect(init).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' } });
    expect(JSON.parse(init.body as string)).toEqual({ jsonrpc: '2.0', id: expect.any(Number), method: 'getTransaction', params: { hash: HASH } });
    expect(JSON.parse(rpc.mock.calls[1]![1].body as string).params).toEqual({ hash: HASH2 });
    expect(win.open).not.toHaveBeenCalled();
  });

  it('mainnet asks the mainnet RPC', async () => {
    keep('order-17', {}, MAINNET_ORIGIN);
    const rpc = fakeRpc({ [HASH]: found('NOT_FOUND') });
    await new ManateeWallet({ network: 'mainnet' }).getOperationsStatus('order-17');
    expect(rpc.mock.calls[0]![0]).toBe('https://rpc.lightsail.network');
  });

  describe('a record without authorization (the call needed only the fee): as checkRecord', () => {
    it('found and succeeded: success with that hash, kept, and answered later without a request', async () => {
      keep('order-17', { hashes: [HASH, HASH2] });
      const rpc = fakeRpc({ [HASH]: found('NOT_FOUND'), [HASH2]: found('SUCCESS') });
      const wallet = testnet();
      expect(await wallet.getOperationsStatus('order-17')).toEqual({ status: 'success', txHash: HASH2 });
      expect(kept()['order-17']).toMatchObject({ status: 'success', txHash: HASH2 });
      expect(await wallet.getOperationsStatus('order-17')).toEqual({ status: 'success', txHash: HASH2 });
      expect(rpc).toHaveBeenCalledTimes(2);
    });

    it('a success wins over a failure, whatever the order', async () => {
      keep('order-17', { hashes: [HASH, HASH2] });
      fakeRpc({ [HASH]: found('FAILED'), [HASH2]: found('SUCCESS') });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'success', txHash: HASH2 });
    });

    it('failed on the ledger: failed with that hash, kept', async () => {
      keep('order-17', {});
      const rpc = fakeRpc({ [HASH]: found('FAILED') });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'failed', txHash: HASH });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'failed', txHash: HASH });
      expect(rpc).toHaveBeenCalledTimes(1);
    });

    it('one failed and an earlier envelope not seen: pending while it can still be applied, then failed, or not known once the RPC forgot', async () => {
      keep('order-17', { hashes: [HASH, HASH2], firstLedger: 1000, maxLedger: 1060 });
      fakeRpc({ [HASH]: found('FAILED', 1010), [HASH2]: found('NOT_FOUND', 1010) });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'pending' });
      fakeRpc({ [HASH]: found('FAILED', 1100, 1001), [HASH2]: found('NOT_FOUND', 1100, 1001) });
      expect((await testnet().getOperationsStatus('order-17')).error).toMatchObject({ code: -6, reason: 'outcome-unknown' });
      fakeRpc({ [HASH]: found('FAILED', 1100, 1000), [HASH2]: found('NOT_FOUND', 1100, 1000) });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'failed', txHash: HASH });
    });

    it('not found and still open: pending, not kept, asked again next time', async () => {
      keep('order-17', { maxLedger: 1060 });
      // The next ledger, 1059, can still hold it.
      const rpc = fakeRpc({ [HASH]: found('NOT_FOUND', 1058) });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'pending' });
      expect(kept()['order-17']).not.toHaveProperty('status');
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'pending' });
      expect(rpc).toHaveBeenCalledTimes(2);
    });

    it('not found and expired: failed without a hash, kept', async () => {
      keep('order-17', { firstLedger: 1000, maxLedger: 1060 });
      // The next ledger, 1060, is past its bounds.
      fakeRpc({ [HASH]: found('NOT_FOUND', 1059, 1000) });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'failed' });
      expect(kept()['order-17']).toMatchObject({ status: 'failed' });
      expect(kept()['order-17']).not.toHaveProperty('txHash');
    });

    it('the RPC no longer keeps the ledgers it could be in: -6 outcome-unknown, never failed', async () => {
      keep('order-17', { firstLedger: 1000, maxLedger: 1060 });
      fakeRpc({ [HASH]: found('NOT_FOUND', 200_000, 1001) });
      const { error, status } = await testnet().getOperationsStatus('order-17');
      expect(error).toMatchObject({ code: -6, reason: 'outcome-unknown' });
      expect(status).toBeUndefined();
      expect(kept()['order-17']).not.toHaveProperty('status');
    });

    it('the most cautious view across the hashes: the earliest latest ledger, the latest oldest one', async () => {
      keep('order-17', { hashes: [HASH, HASH2], firstLedger: 1000, maxLedger: 1060 });
      fakeRpc({ [HASH]: found('NOT_FOUND', 1100, 900), [HASH2]: found('NOT_FOUND', 1050, 900) });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'pending' });
      fakeRpc({ [HASH]: found('NOT_FOUND', 1100, 900), [HASH2]: found('NOT_FOUND', 1100, 1001) });
      expect((await testnet().getOperationsStatus('order-17')).error).toMatchObject({ reason: 'outcome-unknown' });
    });

    it('never asks for the nonce entry', async () => {
      keep('order-17', {});
      const rpc = fakeRpc({ [HASH]: found('NOT_FOUND', 1100) });
      await testnet().getOperationsStatus('order-17');
      expect(asked(rpc).map(([method]) => method)).toEqual(['getTransaction']);
    });
  });

  describe('a record with the account’s authorization: the envelopes and the authorization, together', () => {
    /** The authorization expires after ledger 1060; an absent nonce entry proves it was never used when read up to ledger 1719. */
    const withAuth = (record: Record<string, unknown> = {}) => keep('order-17', { authorization: AUTHORIZATION, ...record });
    /** getLedgerEntries: the nonce entry there (written in `lastModified`), or not. */
    const nonce = (latestLedger: number, lastModified?: number) => ({
      latestLedger,
      entries: lastModified === undefined ? [] : [{ key: AUTHORIZATION.nonceKey, xdr: 'AAAA', lastModifiedLedgerSeq: lastModified, liveUntilLedgerSeq: lastModified + 720 }],
    });
    /** A transaction envelope, base64, with these bytes (an authorization entry's XDR) somewhere inside, or none. */
    const envelope = (entry?: string) =>
      Buffer.concat([Buffer.from(`00000002${'aa'.repeat(40)}`, 'hex'), entry ? Buffer.from(entry, 'base64') : Buffer.alloc(0), Buffer.alloc(20)]).toString('base64');
    const tx = (ledger: number, status: string, txHash: string, entry?: string) => ({ status, ledger, txHash, envelopeXdr: envelope(entry), applicationOrder: 1 });
    /** getTransactions, one page per call. */
    const pages = (...list: Array<{ transactions: unknown[]; cursor?: string }>) => {
      let n = 0;
      return async (_init: RequestInit, _params: Record<string, unknown>) => {
        const page = list[Math.min(n++, list.length - 1)]!;
        return reply({ latestLedger: 1100, oldestLedger: 900, cursor: '', ...page });
      };
    };

    describe('every cell of the table', () => {
      // The record: hashes HASH and HASH2, ledgers 1000 to 1059.
      const envelopes = {
        success: { [HASH]: found('NOT_FOUND', 1100), [HASH2]: found('SUCCESS', 1100) },
        possible: { [HASH]: found('NOT_FOUND', 1050), [HASH2]: found('NOT_FOUND', 1050) },
        'ruled out, with a failure': { [HASH]: found('FAILED', 1100), [HASH2]: found('NOT_FOUND', 1100) },
        'ruled out, none on the ledger': { [HASH]: found('NOT_FOUND', 1100), [HASH2]: found('NOT_FOUND', 1100) },
        lost: { [HASH]: found('NOT_FOUND', 1100, 1001), [HASH2]: found('NOT_FOUND', 1100, 1001) },
      };
      const authorizations = {
        success: { getLedgerEntries: nonce(1100, 1005), getTransactions: pages({ transactions: [tx(1005, 'SUCCESS', HASH4, CONTRACT_ENTRY)] }) },
        possible: { getLedgerEntries: nonce(1060) },
        'ruled out': { getLedgerEntries: nonce(1719) },
        lost: { getLedgerEntries: nonce(1720) },
      };
      const S2 = { status: 'success', txHash: HASH2 };
      const S4 = { status: 'success', txHash: HASH4 };
      const P = { status: 'pending' };
      const U = 'outcome-unknown';
      const table: Record<keyof typeof envelopes, Record<keyof typeof authorizations, object | string>> = {
        success: { success: S2, possible: S2, 'ruled out': S2, lost: S2 },
        possible: { success: S4, possible: P, 'ruled out': P, lost: P },
        'ruled out, with a failure': { success: S4, possible: P, 'ruled out': { status: 'failed', txHash: HASH }, lost: U },
        'ruled out, none on the ledger': { success: S4, possible: P, 'ruled out': { status: 'failed' }, lost: U },
        lost: { success: S4, possible: P, 'ruled out': U, lost: U },
      };
      for (const [e, row] of Object.entries(table)) {
        for (const [a, expected] of Object.entries(row)) {
          it(`envelopes ${e}, authorization ${a}: ${typeof expected === 'string' ? expected : JSON.stringify(expected)}`, async () => {
            withAuth({ hashes: [HASH, HASH2], firstLedger: 1000, maxLedger: 1060 });
            const rpc = fakeRpc({ ...envelopes[e as keyof typeof envelopes], ...authorizations[a as keyof typeof authorizations] });
            const answer = await testnet().getOperationsStatus('order-17');
            if (typeof expected === 'string') {
              expect(answer.error).toMatchObject({ code: -6, reason: expected });
              expect(answer.status).toBeUndefined();
            } else expect(answer).toEqual(expected);
            const final = typeof expected !== 'string' && (expected as { status: string }).status !== 'pending';
            if (final) expect(kept()['order-17']).toMatchObject(expected);
            else expect(kept()['order-17']).not.toHaveProperty('status');
            // An envelope's own success needs nothing more; otherwise the nonce entry is asked.
            expect(asked(rpc).some(([method]) => method === 'getLedgerEntries')).toBe(e !== 'success');
          });
        }
      }
    });

    it('each kind of evidence at its own latest ledger: a lagging transaction RPC is pending, never failed', async () => {
      // getTransaction is behind (1050: an envelope may still land); the nonce answer is past the expiration.
      withAuth();
      fakeRpc({ [HASH]: found('NOT_FOUND', 1050, 900), getLedgerEntries: nonce(1061) });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'pending' });
      // And the other way round: the envelopes are ruled out, the authorization can still be used.
      withAuth();
      fakeRpc({ [HASH]: found('NOT_FOUND', 1100, 900), getLedgerEntries: nonce(1060) });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'pending' });
    });

    it('the envelopes as round 1: one failed and an earlier one not seen is ruled out only once none can land, and lost once the RPC forgot', async () => {
      withAuth({ hashes: [HASH, HASH2] });
      fakeRpc({ [HASH]: found('FAILED', 1050), [HASH2]: found('NOT_FOUND', 1050), getLedgerEntries: nonce(1100) });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'pending' });
      fakeRpc({ [HASH]: found('FAILED', 1100, 1001), [HASH2]: found('NOT_FOUND', 1100, 1001), getLedgerEntries: nonce(1100) });
      expect((await testnet().getOperationsStatus('order-17')).error).toMatchObject({ code: -6, reason: 'outcome-unknown' });
      fakeRpc({ [HASH]: found('FAILED', 1100, 1000), [HASH2]: found('NOT_FOUND', 1100, 1000), getLedgerEntries: nonce(1100) });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'failed', txHash: HASH });
    });

    it('the authorization’s edges: possible up to its expiration, ruled out up to conclusiveUntilLedger, lost after', async () => {
      for (const [L, expected] of [[1060, 'pending'], [1061, 'failed'], [1719, 'failed'], [1720, 'unknown']] as const) {
        withAuth();
        fakeRpc({ [HASH]: found('NOT_FOUND', 1100), getLedgerEntries: nonce(L) });
        const answer = await testnet().getOperationsStatus('order-17');
        if (expected === 'unknown') expect(answer.error, String(L)).toMatchObject({ code: -6, reason: 'outcome-unknown' });
        else expect(answer, String(L)).toEqual({ status: expected });
      }
    });

    it('the transaction that used the authorization: in its entry’s ledger, succeeded, carrying the bytes taken from the nonce key', async () => {
      withAuth();
      const rpc = fakeRpc({
        [HASH]: found('NOT_FOUND', 1100),
        getLedgerEntries: nonce(1100, 1005),
        getTransactions: pages({
          transactions: [
            tx(1005, 'FAILED', HASH2, CONTRACT_ENTRY),
            tx(1005, 'SUCCESS', HASH3, ACCOUNT_ENTRY),
            tx(1005, 'SUCCESS', HASH3, CONTRACT_ENTRY_1061),
            tx(1005, 'SUCCESS', HASH3),
            tx(1005, 'SUCCESS', HASH4, CONTRACT_ENTRY),
          ],
          cursor: 'c1',
        }),
      });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'success', txHash: HASH4 });
      expect(asked(rpc)).toEqual([
        ['getTransaction', { hash: HASH }],
        ['getLedgerEntries', { keys: [AUTHORIZATION.nonceKey] }],
        ['getTransactions', { startLedger: 1005, pagination: { limit: 200 } }],
      ]);
      expect(kept()['order-17']).toMatchObject({ status: 'success', txHash: HASH4 });
    });

    it('the same for an account (G...) address’s authorization', async () => {
      withAuth({ authorization: { ...AUTHORIZATION, nonceKey: ACCOUNT_NONCE_KEY } });
      fakeRpc({
        [HASH]: found('NOT_FOUND', 1100),
        getLedgerEntries: nonce(1100, 1005),
        getTransactions: pages({ transactions: [tx(1005, 'SUCCESS', HASH2, CONTRACT_ENTRY), tx(1005, 'SUCCESS', HASH3, ACCOUNT_ENTRY)] }),
      });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'success', txHash: HASH3 });
    });

    it('the lookup pages by cursor until it is found', async () => {
      withAuth();
      const rpc = fakeRpc({
        [HASH]: found('NOT_FOUND', 1100),
        getLedgerEntries: nonce(1100, 1005),
        getTransactions: pages({ transactions: [tx(1005, 'SUCCESS', HASH2), tx(1005, 'SUCCESS', HASH3)], cursor: 'c1' }, { transactions: [tx(1005, 'SUCCESS', HASH4, CONTRACT_ENTRY)], cursor: 'c2' }),
      });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'success', txHash: HASH4 });
      expect(asked(rpc).slice(2)).toEqual([
        ['getTransactions', { startLedger: 1005, pagination: { limit: 200 } }],
        ['getTransactions', { pagination: { cursor: 'c1', limit: 200 } }],
      ]);
    });

    it('not in its ledger: success without a hash, kept so; the lookup stops at the first transaction of a later ledger', async () => {
      withAuth();
      const rpc = fakeRpc({
        [HASH]: found('NOT_FOUND', 1100),
        getLedgerEntries: nonce(1100, 1005),
        getTransactions: pages({ transactions: [tx(1005, 'SUCCESS', HASH2), tx(1006, 'SUCCESS', HASH3, CONTRACT_ENTRY)], cursor: 'c1' }),
      });
      const wallet = testnet();
      expect(await wallet.getOperationsStatus('order-17')).toEqual({ status: 'success' });
      expect(asked(rpc).filter(([method]) => method === 'getTransactions')).toHaveLength(1);
      expect(kept()['order-17']).toMatchObject({ status: 'success' });
      expect(kept()['order-17']).not.toHaveProperty('txHash');
      // Final: answered from the record.
      expect(await wallet.getOperationsStatus('order-17')).toEqual({ status: 'success' });
      expect(rpc).toHaveBeenCalledTimes(3);
    });

    it('the lookup reads at most 10 pages', async () => {
      withAuth();
      const rpc = fakeRpc({
        [HASH]: found('NOT_FOUND', 1100),
        getLedgerEntries: nonce(1100, 1005),
        getTransactions: pages({ transactions: [tx(1005, 'SUCCESS', HASH2)], cursor: 'more' }),
      });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'success' });
      expect(asked(rpc).filter(([method]) => method === 'getTransactions')).toHaveLength(10);
    });

    it('the lookup fails, or finds nothing it can read: still success, without a hash', async () => {
      const failures: RpcAnswer[] = [
        async () => {
          throw new TypeError('Failed to fetch');
        },
        async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'startLedger must be between the oldest ledger' } }) }),
        { transactions: 'none' },
        { transactions: [{ status: 'SUCCESS', ledger: 1005, txHash: HASH2, envelopeXdr: '%%%not base64' }, null, { ledger: 'x' }] },
        async (init) => new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
      ];
      for (const getTransactions of failures) {
        resetOperationsMemory();
        withAuth();
        fakeRpc({ [HASH]: found('NOT_FOUND', 1100), getLedgerEntries: nonce(1100, 1005), getTransactions });
        const answer = testnet().getOperationsStatus('order-17');
        await vi.advanceTimersByTimeAsync(15_000);
        expect(await answer).toEqual({ status: 'success' });
      }
    });

    it('an entry without the ledger it was written in: success, without looking', async () => {
      withAuth();
      const rpc = fakeRpc({ [HASH]: found('NOT_FOUND', 1100), getLedgerEntries: { latestLedger: 1100, entries: [{ key: AUTHORIZATION.nonceKey, xdr: 'AAAA' }] } });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'success' });
      expect(asked(rpc).map(([method]) => method)).toEqual(['getTransaction', 'getLedgerEntries']);
    });

    it('an answer without entries at all is an entry not there', async () => {
      withAuth();
      fakeRpc({ [HASH]: found('NOT_FOUND', 1100), getLedgerEntries: { latestLedger: 1050 } });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'pending' });
      fakeRpc({ [HASH]: found('NOT_FOUND', 1100), getLedgerEntries: { latestLedger: 1050, entries: null } });
      expect(await testnet().getOperationsStatus('order-17')).toEqual({ status: 'pending' });
    });

    it('answers the RPC sends that cannot be read: -2 rpc-unavailable', async () => {
      const cases: Array<Record<string, RpcAnswer>> = [
        { [HASH]: found('NOT_FOUND', 1100, 0), getLedgerEntries: nonce(1100) },
        { [HASH]: found('NOT_FOUND', 0, 0), getLedgerEntries: nonce(1100) },
        { [HASH]: found('NOT_FOUND', 1000, 1001), getLedgerEntries: nonce(1100) },
        { [HASH]: found('NOT_FOUND'), getLedgerEntries: { entries: [] } },
        { [HASH]: found('NOT_FOUND'), getLedgerEntries: { latestLedger: 0, entries: [] } },
        { [HASH]: found('NOT_FOUND'), getLedgerEntries: { latestLedger: 1100, entries: 'none' } },
        { [HASH]: found('NOT_FOUND'), getLedgerEntries: { latestLedger: 1100, entries: [null] } },
        {
          [HASH]: found('NOT_FOUND'),
          getLedgerEntries: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'invalid key' } }) }),
        },
        {
          [HASH]: found('NOT_FOUND'),
          getLedgerEntries: async () => {
            throw new TypeError('Failed to fetch');
          },
        },
      ];
      for (const answers of cases) {
        withAuth();
        fakeRpc(answers);
        const { error } = await testnet().getOperationsStatus('order-17');
        expect(error, JSON.stringify(answers)).toMatchObject({ code: -2, reason: 'rpc-unavailable' });
      }
      expect(kept()['order-17']).not.toHaveProperty('status');
    });

    it('the abort signal also stops the nonce request and the lookup', async () => {
      const hanging: RpcAnswer = async (init) => new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      for (const answers of [
        { [HASH]: found('NOT_FOUND'), getLedgerEntries: hanging },
        { [HASH]: found('NOT_FOUND'), getLedgerEntries: nonce(1010, 1005), getTransactions: hanging },
      ]) {
        withAuth();
        fakeRpc(answers);
        const controller = new AbortController();
        const answer = testnet().getOperationsStatus('order-17', { signal: controller.signal });
        await flush();
        controller.abort();
        expect((await answer).error).toMatchObject({ code: -1, reason: 'aborted' });
        expect(kept()['order-17']).not.toHaveProperty('status');
      }
    });
  });

  describe('a final status goes only into the record it was learnt from', () => {
    /** getOperationsStatus with the RPC's first answer held back until `go()`. */
    function held() {
      let go!: () => void;
      const gate = new Promise<void>((resolve) => (go = resolve));
      fakeRpc({ [HASH]: async (_init) => gate.then(() => reply(found('SUCCESS'))) });
      const answer = testnet().getOperationsStatus('order-17');
      return { answer, go };
    }

    it('its own record: kept', async () => {
      keep('order-17', { authorization: AUTHORIZATION });
      const { answer, go } = held();
      go();
      expect(await answer).toEqual({ status: 'success', txHash: HASH });
      expect(kept()['order-17']).toMatchObject({ status: 'success', txHash: HASH });
    });

    it('a record of another request under the same requestId since (another createdAt): left as it is', async () => {
      keep('order-17', { authorization: AUTHORIZATION, createdAt: Date.now() - 1000 });
      const { answer, go } = held();
      keep('order-17', { authorization: AUTHORIZATION });
      go();
      expect(await answer).toEqual({ status: 'success', txHash: HASH });
      expect(kept()['order-17']).not.toHaveProperty('status');
    });

    it('its record with other hashes since (a rebuilt envelope): left as it is', async () => {
      keep('order-17', { authorization: AUTHORIZATION });
      const { answer, go } = held();
      keep('order-17', { authorization: AUTHORIZATION, hashes: [HASH2, HASH] });
      go();
      await answer;
      expect(kept()['order-17']).not.toHaveProperty('status');
    });

    it('its record with a status since: not overwritten', async () => {
      keep('order-17', { authorization: AUTHORIZATION });
      const { answer, go } = held();
      keep('order-17', { authorization: AUTHORIZATION, status: 'failed', txHash: HASH2 });
      go();
      await answer;
      expect(kept()['order-17']).toMatchObject({ status: 'failed', txHash: HASH2 });
    });

    it('its record gone since: not written back', async () => {
      keep('order-17', { authorization: AUTHORIZATION });
      const { answer, go } = held();
      win.store.items.delete(keyOf('order-17'));
      go();
      await answer;
      expect(recordKeys()).toEqual([]);
    });
  });

  it('the RPC cannot be reached, or answers what cannot be read: -2 rpc-unavailable', async () => {
    keep('order-17', {});
    const cases: RpcAnswer[] = [
      async () => {
        throw new TypeError('Failed to fetch');
      },
      async () => ({ ok: false, status: 503, text: async () => '<html>Service Unavailable</html>' }),
      async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'invalid' } }) }),
      { status: 'MAYBE', latestLedger: 1010, oldestLedger: 900 },
      { status: 'NOT_FOUND', latestLedger: 800, oldestLedger: 900 },
      { status: 'NOT_FOUND', latestLedger: -1, oldestLedger: 0 },
      { status: 'NOT_FOUND', latestLedger: 1010, oldestLedger: 0 },
    ];
    for (const answer of cases) {
      fakeRpc({ [HASH]: answer });
      const { error } = await testnet().getOperationsStatus('order-17');
      expect(error, String(answer)).toMatchObject({ code: -2, reason: 'rpc-unavailable' });
    }
    expect(kept()['order-17']).not.toHaveProperty('status');
  });

  it('no answer within 15 s: -2 rpc-unavailable', async () => {
    keep('order-17', {});
    fakeRpc({
      [HASH]: (init) =>
        new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
    });
    const answer = testnet().getOperationsStatus('order-17');
    let settled = false;
    void answer.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await answer).error).toMatchObject({ code: -2, reason: 'rpc-unavailable' });
  });

  it('the abort signal: already aborted, no request; aborted while waiting, the request stops; -1 aborted', async () => {
    keep('order-17', {});
    const rpc = fakeRpc({
      [HASH]: (init) =>
        new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
    });
    expect((await testnet().getOperationsStatus('order-17', { signal: AbortSignal.abort() })).error).toMatchObject({ code: -1, reason: 'aborted' });
    expect(rpc).not.toHaveBeenCalled();
    const controller = new AbortController();
    const answer = testnet().getOperationsStatus('order-17', { signal: controller.signal });
    await flush();
    expect(rpc).toHaveBeenCalledTimes(1);
    controller.abort();
    expect((await answer).error).toMatchObject({ code: -1, reason: 'aborted' });
  });

  it('a requestId not known: -6 unknown-request-id, never failed, and no request', async () => {
    const rpc = fakeRpc({});
    const { error, status } = await testnet().getOperationsStatus('never-seen');
    expect(error).toEqual({ code: -6, reason: 'unknown-request-id', message: expect.any(String) });
    expect(status).toBeUndefined();
    // Another wallet site's record is not this one's.
    keep('order-17', {}, MAINNET_ORIGIN);
    expect((await testnet().getOperationsStatus('order-17')).error).toMatchObject({ code: -6 });
    expect((await testnet().getOperationsStatus(42 as unknown as string)).error).toMatchObject({ code: -3 });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('a wallet on this machine needs rpcUrl: -3 without it, and asks it when given', async () => {
    keep('order-17', {}, 'http://localhost:5173');
    const rpc = fakeRpc({ [HASH]: found('SUCCESS') });
    const { error } = await new ManateeWallet({ network: 'testnet', walletUrl: 'http://localhost:5173' }).getOperationsStatus('order-17');
    expect(error).toMatchObject({ code: -3 });
    expect(error?.message).toMatch(/rpcUrl/);
    expect(rpc).not.toHaveBeenCalled();
    const wallet = new ManateeWallet({ network: 'testnet', walletUrl: 'http://localhost:5173', rpcUrl: 'http://localhost:8000/rpc' });
    expect(await wallet.getOperationsStatus('order-17')).toEqual({ status: 'success', txHash: HASH });
    expect(rpc.mock.calls[0]![0]).toBe('http://localhost:8000/rpc');
  });

  it('rpcUrl: https, or http on this machine; anything else throws', () => {
    for (const good of ['https://rpc.example', 'https://rpc.example:8443/soroban/rpc?key=1', 'http://localhost:8000/rpc', 'http://127.0.0.1:8000']) {
      expect(() => new ManateeWallet({ network: 'testnet', rpcUrl: good }), good).not.toThrow();
    }
    for (const bad of ['http://rpc.example', 'http://localhost.evil.example', 'ftp://rpc.example', 'https://user:pass@rpc.example', 'javascript:alert(1)', 'not a url']) {
      expect(() => new ManateeWallet({ network: 'testnet', rpcUrl: bad }), bad).toThrow(TypeError);
    }
  });

  it('the whole path: submitOperations, then the status', async () => {
    const wallet = testnet();
    const answer = wallet.submitOperations([OPERATION]);
    win.popup.ready();
    win.popup.handOver({ txHash: HASH2, hashes: [HASH2, HASH], firstLedger: 1000, maxLedger: 1060 });
    win.popup.closing();
    const { requestId: id } = await answer;
    fakeRpc({ [HASH2]: found('NOT_FOUND', 1001), [HASH]: found('NOT_FOUND', 1001), getLedgerEntries: { latestLedger: 1001 } });
    expect(await wallet.getOperationsStatus(id!)).toEqual({ status: 'pending' });
    fakeRpc({ [HASH2]: found('SUCCESS', 1003) });
    expect(await wallet.getOperationsStatus(id!)).toEqual({ status: 'success', txHash: HASH2 });
  });
});
