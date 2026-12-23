// The popup and the SDK that sites use each define the protocol between them.
// This holds the two together. The SDK is not a dependency of the wallet: its
// sources are read by path, in this test only. The `expectTypeOf` checks fail
// `npm run typecheck`, not the test run.

import { nonceLedgerKey } from '@manatee/chain';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import reference from '../../../packages/sdk/docs/reference.md?raw';
import { errors } from '../../../packages/sdk/src/errors';
import { type AckMessage, type CancelMessage, type Method, PROTOCOL_VERSION, PROTOCOL as SDK_PROTOCOL, type RequestMessage } from '../../../packages/sdk/src/protocol';
import type { ErrorReason } from '../../../packages/sdk/src/types';
import { ManateeWallet } from '../../../packages/sdk/src/wallet';
import { MAINNET, TESTNET } from '../config/networks';
import { CODES, type HandOver, type Incoming, PROTOCOL, type Reason, type Request, VERSIONS, protocolError } from './protocol';
import { PopupTransport, type PopupWindow } from './transport';

const SITE = 'https://site.example';
const ACCOUNT = TESTNET.contracts.deployer!;
const XDR = 'AAAAAA==';

/** A message event as a window gets it: a copy of the data, later. */
function deliver(to: EventTarget, data: unknown, origin: string, source: unknown): void {
  const event = Object.assign(new Event('message'), { data: structuredClone(data), origin, source });
  queueMicrotask(() => to.dispatchEvent(event));
}

/** The SDK's client on this page, with the popup's own transport in the window it opens; `handle` is the person. */
function connect(handle: (request: Request, popup: PopupTransport, page: EventTarget) => void, network = TESTNET) {
  const asked: Request[] = [];
  const cancelled = vi.fn();
  vi.spyOn(window, 'open').mockImplementation((url) => {
    expect(new URL(String(url)).origin).toBe(network.origin);
    const opened = {
      closed: false,
      close: () => void (opened.closed = true),
      postMessage: (data: unknown, target: string) => {
        if (target === network.origin) deliver(page, data, SITE, opener);
      },
    };
    const opener = {
      postMessage: (data: unknown, target: string) => {
        if (target === '*' || target === SITE) deliver(window, data, network.origin, opened);
      },
    };
    const page = Object.assign(new EventTarget(), { opener, close: opened.close });
    const popup = new PopupTransport(page as unknown as PopupWindow, network.id);
    const request = (r: Request) => {
      asked.push(r);
      handle(r, popup, page);
    };
    queueMicrotask(() => popup.start({ request, cancel: cancelled }));
    return opened as unknown as Window;
  });
  return { wallet: new ManateeWallet({ network: network.id === 'mainnet' ? 'mainnet' : 'testnet' }), asked, cancelled };
}

afterEach(() => localStorage.clear());

describe('the popup and the SDK define the same protocol', () => {
  it('has one name, and the popup speaks the version the SDK asks for', () => {
    expect(PROTOCOL).toBe(SDK_PROTOCOL);
    expect(VERSIONS).toContain(PROTOCOL_VERSION);
  });

  it('has the same methods and the same messages to the popup', () => {
    expectTypeOf<Exclude<Request['method'], 'refused'>>().toEqualTypeOf<Method>();
    expectTypeOf<Incoming['type']>().toEqualTypeOf<(RequestMessage | AckMessage | CancelMessage)['type']>();
  });

  it('has no reason from the popup that the SDK’s types do not name', () => {
    expectTypeOf<Reason>().toExtend<ErrorReason>();
  });

  it('lists in the SDK’s reference every reason a site can get, from the popup or the SDK itself, with its code', () => {
    const own = Object.values(errors).map((make) => make(''));
    const given = [...Object.entries(CODES), ...own.flatMap((e) => (e.reason === undefined ? [] : [[e.reason, e.code]]))];
    const rows = [...reference.matchAll(/^\| `([a-z-]+)` \| (-\d) \|/gm)].map(([, reason, code]) => `${reason} ${code}`);
    expect(rows.sort()).toEqual([...new Set(given.map(([reason, code]) => `${reason} ${code}`))].sort());

    const codes = [...reference.matchAll(/^\| `(-\d)` \|/gm)].map(([, code]) => Number(code));
    expect(codes).toEqual(expect.arrayContaining(given.map(([, code]) => code)));
  });
});

describe('the SDK’s client and the popup’s transport, talking to each other', () => {
  it('getAddress comes back with the address', async () => {
    const { wallet, asked } = connect((_, popup) => popup.respond({ result: { address: ACCOUNT } }));
    expect(await wallet.getAddress()).toEqual({ address: ACCOUNT });
    expect(asked).toMatchObject([{ method: 'getAddress' }]);
  });

  it('signAuthEntry arrives with the entry, the account and the network the wallet is on', async () => {
    for (const network of [MAINNET, TESTNET]) {
      const { wallet, asked } = connect((_, popup) => popup.respond({ result: { signedAuthEntry: XDR, signerAddress: ACCOUNT } }), network);
      expect(await wallet.signAuthEntry(XDR, { address: ACCOUNT })).toEqual({ signedAuthEntry: XDR, signerAddress: ACCOUNT });
      expect(asked).toMatchObject([{ method: 'signAuthEntry', authEntry: XDR, opts: { address: ACCOUNT, networkPassphrase: network.networkPassphrase } }]);
    }
  });

  it('submitOperations arrives whole, and the SDK acknowledges what the popup hands over', async () => {
    const hash = 'ab'.repeat(32);
    const authorization = { nonceKey: nonceLedgerKey(ACCOUNT, 7n), expirationLedger: 1060, conclusiveUntilLedger: 1719 };
    const data: HandOver = { txHash: hash, hashes: [hash], firstLedger: 1000, maxLedger: 1060, authorization };
    const acknowledged = vi.fn();
    const { wallet, asked } = connect(async (request, popup) => {
      if (request.method !== 'submitOperations') return popup.respond({ error: protocolError('internal-error') });
      await popup.handOver(data).then(acknowledged);
      popup.respond({ result: { requestId: request.opts.requestId } });
    });
    const opts = { address: ACCOUNT, memo: XDR, preconditions: XDR, requestId: 'site-1' };
    expect(await wallet.submitOperations([XDR], opts)).toEqual({ requestId: 'site-1' });
    expect(acknowledged).toHaveBeenCalledOnce();
    expect(asked).toMatchObject([{ method: 'submitOperations', operations: [XDR], opts: { ...opts, networkPassphrase: TESTNET.networkPassphrase } }]);
  });

  it('every error of the popup reaches the site as it was sent', async () => {
    for (const reason of Object.keys(CODES) as Reason[]) {
      const error = protocolError(reason, ['detail']);
      const { wallet } = connect((_, popup) => popup.respond({ error }));
      expect(await wallet.getAddress(), reason).toEqual({ error });
    }
  });

  it('the site hears that the window closed, and the popup that the site gave up', async () => {
    const closing = connect((_request, _popup, page) => page.dispatchEvent(new Event('pagehide')));
    expect(await closing.wallet.getAddress()).toMatchObject({ error: { reason: 'popup-closed' } });

    const giveUp = new AbortController();
    const { wallet, cancelled } = connect(() => giveUp.abort());
    expect(await wallet.getAddress({ signal: giveUp.signal })).toMatchObject({ error: { reason: 'aborted' } });
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
  });
});
