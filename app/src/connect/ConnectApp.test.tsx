// The authorisation page driven by a fake site: what it shows, what the site
// hears and when, with the mock wallet behind it.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AuthEntry, ascii, base64Encode, encodeXdr, scAddressFromStrKey, scvAddress, scvBytes, scvMap, scvString, scvSymbol, scvU32, scvVec, scvVoid, writeAuthEntry, writeScAddress } from '@manatee/core';
import { I18nProvider } from '../i18n';
import { type CallView, describeCall } from './describe';
import { NetworkUnavailable } from '../wallet/errors';
import { ConnectApp, type ConnectDev } from './ConnectApp';
import { MOCK_OTHER_WALLET, MOCK_WALLET, MockConnectService, type MockConnectSetup } from './mock/MockConnectService';
import { CONNECT_STATES } from './mock/scenarios';
import type { Request } from './protocol';
import type { Transport, TransportHandlers } from './transport';
import type { Review } from './service';

const PASSPHRASE = 'Test SDF Network ; September 2015';

class FakeSite implements Transport {
  answered = false;
  closed = false;
  readonly heard: unknown[] = [];
  handlers: TransportHandlers | null = null;
  constructor(private readonly opener = true) {}
  start(handlers: TransportHandlers) {
    this.handlers = handlers;
    return this.opener ? ('waiting' as const) : ('no-opener' as const);
  }
  respond(a: unknown) {
    if (this.answered) return;
    this.answered = true;
    this.heard.push(a);
  }
  /** What the site hears of a hand-over. */
  hear(data: unknown) {
    if (!this.answered) this.heard.push({ signed: data });
  }
  /** Acknowledged at once. */
  handOver(data: unknown): Promise<void> {
    this.hear(data);
    return Promise.resolve();
  }
  close() {
    this.closed = true;
  }
  ask(request: Request, origin = 'https://site.example') {
    act(() => this.handlers?.request(request, origin));
  }
}

const review = (): Review => {
  const r = CONNECT_STATES.find((s) => s.id === 'call')?.setup.review;
  if (!r) throw new Error('no call fixture');
  return r;
};
/** A call of deposit(MOCK_WALLET) on MOCK_OTHER_WALLET, as buildSiteOperation gives it (its SDK does not build in this environment). */
const OPERATION = 'AAAAAAAAABgAAAAAAAAAATw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8PDw8AAAAB2RlcG9zaXQAAAAAAQAAABIAAAABKioqKioqKioqKioqKioqKioqKioqKioqKioqKioqKioAAAAA';
const operations = (n = 1) => Array.from({ length: n }, () => OPERATION);
/** deposit() on MOCK_OTHER_WALLET carrying `entry`, written here (the SDK's writer does not run in this environment). */
const withEntry = (credentials: AuthEntry['credentials']) =>
  base64Encode(
    encodeXdr((w) => {
      w.u32(0).u32(24).u32(0); // no source; INVOKE_HOST_FUNCTION; HOST_FUNCTION_TYPE_INVOKE_CONTRACT
      writeScAddress(w, scAddressFromStrKey(MOCK_OTHER_WALLET));
      w.var(ascii('deposit'), 32).u32(0).u32(1);
      writeAuthEntry(w, { credentials, rootInvocation: { function: { type: 'contractFn', contract: scAddressFromStrKey(MOCK_OTHER_WALLET), functionName: 'deposit', args: [] }, subInvocations: [] } });
    }),
  );
const address = { address: scAddressFromStrKey(MOCK_WALLET), nonce: 1n, signatureExpirationLedger: 1060 };
const submitOps = (ops: unknown = operations(), over: Record<string, unknown> = {}): Request => ({
  id: 'r1',
  method: 'submitOperations',
  operations: ops,
  opts: { networkPassphrase: null, address: MOCK_WALLET, requestId: 'site-1', memo: undefined, preconditions: undefined, ...over },
});


function open(setup: MockConnectSetup = {}, dev?: ConnectDev, opener = true) {
  const service = new MockConnectService(PASSPHRASE, { speed: 0, ...setup });
  const site = new FakeSite(opener);
  const goToWallet = vi.fn();
  render(
    <I18nProvider locale="en">
      <ConnectApp service={service} transport={site} networkName="Testnet" goToWallet={goToWallet} {...(dev ? { dev } : {})} />
    </I18nProvider>,
  );
  return { service, site, goToWallet };
}

/** Past the 600 ms a deciding button waits. */
async function armed() {
  await act(() => vi.advanceTimersByTimeAsync(700));
}
async function settle(ms = 50) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

describe('the authorisation page', () => {
  it('opened without a site: says so, and goes to the wallet with a full page load', async () => {
    vi.useFakeTimers();
    const { goToWallet } = open({}, undefined, false);
    await settle();
    expect(screen.getByRole('heading', { name: 'Nothing to confirm' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open my wallet' }));
    expect(goToWallet).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('connects the wallet used last without a passkey, answering its address alone', async () => {
    vi.useFakeTimers();
    const { site } = open();
    site.ask({ id: 'r1', method: 'getAddress' });
    await settle(400);
    expect(screen.getByRole('heading', { name: 'Connect your wallet?' })).toBeTruthy();
    expect(screen.getByText('site.example')).toBeTruthy();
    const connect = screen.getByRole('button', { name: 'Connect' });
    // A click right away (the second half of a double click) does nothing.
    fireEvent.click(connect);
    expect(site.heard).toEqual([]);
    await armed();
    fireEvent.click(connect);
    expect(site.heard).toEqual([{ result: { address: MOCK_WALLET } }]);
    await settle(2000);
    expect(site.closed).toBe(true);
    vi.useRealTimers();
  });

  it('connects another wallet: a passkey from the tap, shown first, sent only on Connect', async () => {
    vi.useFakeTimers();
    const { site, service } = open({ signIn: 'other' });
    const wait = vi.spyOn(service.passkeyPrompt, 'wait');
    site.ask({ id: 'r1', method: 'getAddress' });
    await settle(400);
    expect(screen.getByText(/CAVC/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use another wallet' }));
    // The ceremony started inside the tap.
    expect(wait).toHaveBeenCalledOnce();
    act(() => service.passkeyPrompt.activate());
    await settle(800);
    expect(site.heard).toEqual([]);
    expect(screen.getByRole('heading', { name: 'Connect your wallet?' })).toBeTruthy();
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(site.heard).toEqual([{ result: { address: MOCK_OTHER_WALLET } }]);
    vi.useRealTimers();
  });

  it('keeps the wallet it showed when the other passkey is not given', async () => {
    vi.useFakeTimers();
    const { site, service } = open({ signIn: 'other' });
    site.ask({ id: 'r1', method: 'getAddress' });
    await settle(400);
    fireEvent.click(screen.getByRole('button', { name: 'Use another wallet' }));
    act(() => service.passkeyPrompt.cancel());
    await settle(800);
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(site.heard).toEqual([{ result: { address: MOCK_WALLET } }]);
    vi.useRealTimers();
  });

  it('stops when the other passkey’s wallet is not set up, or the browser cannot run the wallet', async () => {
    vi.useFakeTimers();
    for (const signIn of ['not-ready', 'unsupported'] as const) {
      const { site, service } = open({ signIn });
      site.ask({ id: 'r1', method: 'getAddress' });
      await settle(400);
      fireEvent.click(screen.getByRole('button', { name: 'Use another wallet' }));
      act(() => service.passkeyPrompt.activate());
      await settle(800);
      expect(screen.getByRole('heading', { name: 'Wallet not set up yet' })).toBeTruthy();
      expect(site.heard).toEqual([{ error: expect.objectContaining({ code: -1, reason: 'account-not-ready' }) }]);
      cleanup();
    }
    vi.useRealTimers();
  });

  it('shows every value under its label: addresses whole, the wallet’s tagged, bytes with their length, lists and maps one step in', async () => {
    vi.useFakeTimers();
    const call = describeCall(
      {
        contract: MOCK_OTHER_WALLET,
        fn: 'place_order',
        args: [
          scvAddress(MOCK_WALLET),
          scvVec([scvU32(1), scvU32(2)]),
          scvMap([
            { key: scvSymbol('note'), val: scvString('weekly buy') },
            { key: scvU32(9), val: scvVoid },
          ]),
          scvBytes(new Uint8Array(250)),
        ],
      },
      MOCK_WALLET,
    );
    const { site } = open({ review: { ...review(), call } });
    site.ask(submitOps());
    await settle(100);
    const card = document.querySelector('.callcard') as HTMLElement;
    const labels = [...card.querySelectorAll('.ty')].map((l) => l.textContent);
    expect(labels).toEqual(['AddressYour wallet', 'Vec (2)', 'u32', 'u32', 'Map (2)', 'Keyu32', 'ValueVoid', 'noteString', 'Bytes (250)']);
    // The wallet's own address whole, like any other.
    expect(card.querySelectorAll('.addr-text')[1]?.textContent).toBe(MOCK_WALLET);
    expect(card.textContent).toContain(`${String.fromCodePoint(0x201c)}weekly buy${String.fromCodePoint(0x201d)}`);
    expect(card.querySelector('.hex .gap')?.textContent).toBe('…');
    expect(card.textContent).not.toContain('0x');
    expect(document.querySelector('.fee')?.textContent).toMatch(/^Network feeabout /);
    vi.useRealTimers();
  });

  it('answers a rejection with -4 and closes', async () => {
    vi.useFakeTimers();
    const { site } = open({ review: review() });
    site.ask(submitOps());
    await settle(100);
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(site.heard).toEqual([{ error: expect.objectContaining({ code: -4, reason: 'user-rejected' }) }]);
    expect(site.closed).toBe(true);
    vi.useRealTimers();
  });

  it('sends after the passkey: the site hears where to find it, then its requestId, and the page goes back', async () => {
    vi.useFakeTimers();
    const { site, service } = open({ review: review() });
    site.ask(submitOps());
    await settle(100);
    expect(screen.getByRole('heading', { name: 'Contract call' })).toBeTruthy();
    expect(screen.getByText('deposit_for_burn')).toBeTruthy();
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
    expect(screen.getByText('Confirm with your passkey')).toBeTruthy();
    act(() => service.passkeyPrompt.activate());
    await settle(100);
    expect(site.heard).toEqual([{ signed: expect.objectContaining({ txHash: expect.stringMatching(/^[0-9a-f]{64}$/) }) }, { result: { requestId: 'site-1' } }]);
    expect(screen.getByRole('heading', { name: 'Confirmed' })).toBeTruthy();
    expect(screen.getByText('Going back to site.example')).toBeTruthy();
    expect(site.closed).toBe(false);
    await settle(1_500);
    expect(site.closed).toBe(true);
    vi.useRealTimers();
  });

  it('stays on the call when the passkey is not given, offering another passkey', async () => {
    vi.useFakeTimers();
    const { site } = open({ review: review(), approve: 'cancelled' });
    site.ask(submitOps());
    await settle(100);
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
    await settle(100);
    expect(site.heard).toEqual([]);
    expect(screen.getByRole('button', { name: 'Use another passkey' })).toBeTruthy();
    vi.useRealTimers();
  });

  it('answers what it does not take at once, and shows the reason', async () => {
    vi.useFakeTimers();
    const { site } = open();
    site.ask({ id: 'r1', method: 'refused', error: { code: -5, message: 'no', reason: 'unsupported-method' } });
    await settle();
    expect(site.heard).toEqual([{ error: expect.objectContaining({ code: -5, reason: 'unsupported-method' }) }]);
    expect(screen.getByText('unsupported-method')).toBeTruthy();
    vi.useRealTimers();
  });

  it('refuses another network before anything else', async () => {
    vi.useFakeTimers();
    const { site } = open({ review: review() });
    site.ask(submitOps(operations(), { networkPassphrase: 'Public Global Stellar Network ; September 2015' }));
    await settle();
    expect(site.heard).toEqual([{ error: expect.objectContaining({ code: -3, reason: 'network-mismatch' }) }]);
    expect(screen.getByText('The site asked for Mainnet. This is your Testnet wallet.')).toBeTruthy();
    vi.useRealTimers();
  });

  it('holds the answer for a different wallet until the person closes, or picks another passkey', async () => {
    vi.useFakeTimers();
    const first = open({ lastWallet: MOCK_OTHER_WALLET, review: review() });
    first.site.ask(submitOps());
    await settle();
    expect(screen.getByRole('heading', { name: 'A different wallet' })).toBeTruthy();
    expect(first.site.heard).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(first.site.heard).toEqual([{ error: expect.objectContaining({ code: -3, reason: 'address-mismatch' }) }]);
    vi.useRealTimers();
  });

  it('goes on to the call when another passkey is this wallet’s', async () => {
    vi.useFakeTimers();
    const { site, service } = open({ lastWallet: MOCK_OTHER_WALLET, review: review() });
    site.ask(submitOps());
    await settle();
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Use another passkey' }));
    act(() => service.passkeyPrompt.activate());
    await settle(100);
    expect(screen.getByRole('heading', { name: 'Contract call' })).toBeTruthy();
    expect(site.heard).toEqual([]);
    vi.useRealTimers();
  });

  it('stops with -1 timeout when left too long, and signs nothing', async () => {
    vi.useFakeTimers();
    const { site } = open({ review: review() }, { decisionMs: 5 * 60_000 });
    site.ask(submitOps());
    await settle(100);
    await settle(5 * 60_000);
    expect(site.heard).toEqual([{ error: expect.objectContaining({ code: -1, reason: 'timeout' }) }]);
    expect(screen.getByRole('heading', { name: 'Not confirmed in time' })).toBeTruthy();
    vi.useRealTimers();
  });

  it('stops for what the checks refuse, without a passkey', async () => {
    vi.useFakeTimers();
    for (const [stop, heading, reason] of [
      [{ kind: 'refused' }, 'Not allowed from a site', 'forbidden-invocation'],
      [{ kind: 'fee-low', fee: 60_800_000n }, 'Fee balance is too low', 'insufficient-fee-balance'],
      [{ kind: 'would-fail', detail: 'Error(Contract, #10)' }, 'This call would fail', 'simulation-failed'],
    ] as const) {
      const { site, service } = open({ prepare: stop });
      const wait = vi.spyOn(service.passkeyPrompt, 'wait');
      site.ask(submitOps());
      await settle(100);
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
      expect(site.heard).toEqual([{ error: expect.objectContaining({ reason }) }]);
      expect(wait).not.toHaveBeenCalled();
      cleanup();
    }
    vi.useRealTimers();
  });

  describe('a request the fee balance does not cover', () => {
    const short = CONNECT_STATES.find((s) => s.id === 'feeshort')?.setup ?? {};
    const notice = 'Fee balance is too lowThe network fee is about 6.08\u00a0XLM. It has 2.00\u00a0XLM.';
    async function asked(setup: MockConnectSetup = {}) {
      const opened = open({ ...short, ...setup });
      opened.site.ask(submitOps());
      await settle(100);
      expect(document.querySelector('.notice')?.textContent).toBe(notice);
      expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
      await armed();
      return opened;
    }
    async function toTopUp() {
      fireEvent.click(screen.getByRole('button', { name: 'Top up fee balance' }));
      await armed();
      expect(screen.getByRole('heading', { name: 'Top up fee balance' })).toBeTruthy();
      expect(screen.getByText('site.example')).toBeTruthy();
      expect(screen.getByText('For a network fee of about 6.08 XLM.')).toBeTruthy();
      expect(screen.getByText('6.10 XLM')).toBeTruthy();
    }
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it('is topped up for here, then shown again to be confirmed; the site hears nothing until then', async () => {
      const { site, service } = await asked();
      await toTopUp();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
      await settle();
      await act(async () => service.passkeyPrompt.activate());
      await settle(100);
      expect(screen.getByRole('heading', { name: 'Contract call' })).toBeTruthy();
      expect(document.querySelector('.notice')).toBeNull();
      expect(site.heard).toEqual([]);
      await armed();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
      await settle();
      await act(async () => service.passkeyPrompt.activate());
      await settle(100);
      expect(site.heard.at(-1)).toEqual({ result: { requestId: 'site-1' } });
    });

    it('comes back with the notice after Back, a passkey not given, or a top-up that failed', async () => {
      const { site, service } = await asked({ toppingUp: 'failed' });
      await toTopUp();
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      expect(document.querySelector('.notice')?.textContent).toBe(notice);
      await armed();
      await toTopUp();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
      await settle();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await settle();
      expect(document.querySelector('.notice')?.textContent).toBe(notice);
      await armed();
      await toTopUp();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
      await settle();
      expect(screen.queryByRole('alert')).toBeNull();
      await act(async () => service.passkeyPrompt.activate());
      await settle(100);
      expect(document.querySelector('.notice')?.textContent).toBe(notice);
      expect(screen.getByRole('alert').textContent).toBe('Nothing was sent.');
      expect(site.heard).toEqual([]);
    });

    it('says when the network did not answer about the top-up, and that another is safe', async () => {
      const { service } = await asked({ toppingUp: 'no-answer' });
      await toTopUp();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
      await settle();
      await act(async () => service.passkeyPrompt.activate());
      await settle(100);
      expect(screen.getByRole('alert').textContent).toBe('The network did not answer in time. Trying again is safe and cannot send twice.');
    });

    it('waits as long again for a decision after the top-up', async () => {
      const { site, service } = await asked();
      await settle(4 * 60_000);
      await toTopUp();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
      // Longer than was left: the passkey, and the network.
      await settle(2 * 60_000);
      await act(async () => service.passkeyPrompt.activate());
      await settle(4 * 60_000);
      expect(site.heard).toEqual([]);
      await settle(2 * 60_000);
      expect(site.heard).toEqual([{ error: expect.objectContaining({ reason: 'timeout' }) }]);
    });

    it('stops when the wallet cannot cover it either, with the fee', async () => {
      const { site } = open({ prepare: { kind: 'fee-low', fee: 60_800_000n } });
      site.ask(submitOps());
      await settle(100);
      expect(screen.getByText('The network fee is about 6.08 XLM. Top up in your wallet, then try again on site.example.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Open my wallet' })).toBeTruthy();
      expect(site.heard).toEqual([{ error: expect.objectContaining({ reason: 'insufficient-fee-balance' }) }]);
    });
  });

  it('closes at the site’s cancel', async () => {
    vi.useFakeTimers();
    const { site } = open({ review: review() });
    site.ask(submitOps());
    await settle(100);
    act(() => site.handlers?.cancel());
    expect(site.closed).toBe(true);
    vi.useRealTimers();
  });

  it('shows a site’s approval with how long it lasts', async () => {
    vi.useFakeTimers();
    const entry = CONNECT_STATES.find((s) => s.id === 'entry')?.setup.review;
    const { site, service } = open({ ...(entry ? { review: entry } : {}) });
    site.ask({ id: 'r1', method: 'signAuthEntry', authEntry: 'AAAA', opts: { networkPassphrase: null, address: MOCK_WALLET } });
    await settle(100);
    expect(screen.getByText('The approval goes to site.example and expires in about 10 minutes.')).toBeTruthy();
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
    act(() => service.passkeyPrompt.activate());
    await settle(100);
    expect(site.heard).toEqual([{ result: { signedAuthEntry: expect.any(String), signerAddress: MOCK_WALLET } }]);
    vi.useRealTimers();
  });
});

describe('the authorisation page when things go wrong', () => {
  it('times out when it comes back to the call after the deadline passed during the passkey', async () => {
    vi.useFakeTimers();
    const { site, service } = open({ review: review() }, { decisionMs: 60_000 });
    site.ask(submitOps());
    await settle(100);
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
    // The deadline passes while the passkey prompt is up.
    await settle(61_000);
    expect(site.heard).toEqual([]);
    // The person gives the passkey up: back on the call, past the deadline.
    act(() => service.passkeyPrompt.cancel());
    await settle(10);
    await settle(10);
    expect(site.heard).toEqual([{ error: expect.objectContaining({ code: -1, reason: 'timeout' }) }]);
    expect(screen.getByRole('heading', { name: 'Not confirmed in time' })).toBeTruthy();
    vi.useRealTimers();
  });

  it('answers when the tap’s work rejects: the network, or anything else', async () => {
    vi.useFakeTimers();
    for (const [error, reason, heading] of [
      [new NetworkUnavailable(), 'rpc-unavailable', 'Could not reach the network.'],
      [new Error('boom'), 'internal-error', 'Can’t do this request'],
    ] as const) {
      const { site, service } = open({ review: review() });
      vi.spyOn(service, 'approve').mockImplementation(() => Promise.reject(error));
      site.ask(submitOps());
      await settle(100);
      await armed();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
      await settle(10);
      expect(site.heard).toEqual([{ error: expect.objectContaining({ reason }) }]);
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
      cleanup();
    }
    vi.useRealTimers();
  });

  it('answers when choosing another passkey rejects', async () => {
    vi.useFakeTimers();
    const network = open({ lastWallet: MOCK_OTHER_WALLET, review: review() });
    vi.spyOn(network.service, 'choosePasskey').mockImplementation(() => Promise.reject(new NetworkUnavailable()));
    network.site.ask(submitOps());
    await settle();
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Use another passkey' }));
    await settle(10);
    expect(screen.getByRole('heading', { name: 'Could not reach the network.' })).toBeTruthy();
    // Nothing was signed: Try again goes back; Close tells the site.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(network.site.heard).toEqual([{ error: expect.objectContaining({ code: -2, reason: 'rpc-unavailable' }) }]);
    cleanup();

    const other = open({ lastWallet: MOCK_OTHER_WALLET, review: review() });
    vi.spyOn(other.service, 'choosePasskey').mockImplementation(() => Promise.reject(new Error('boom')));
    other.site.ask(submitOps());
    await settle();
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Use another passkey' }));
    await settle(10);
    expect(other.site.heard).toEqual([{ error: expect.objectContaining({ code: -1, reason: 'internal-error' }) }]);
    vi.useRealTimers();
  });

  it('stops when the other passkey cannot pay: its fee key does not sign for the fee account', async () => {
    vi.useFakeTimers();
    const { site, service } = open({ lastWallet: MOCK_OTHER_WALLET, review: review(), choose: 'not-ready' });
    site.ask(submitOps());
    await settle();
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Use another passkey' }));
    act(() => service.passkeyPrompt.activate());
    await settle(800);
    expect(screen.getByRole('heading', { name: 'Wallet not set up yet' })).toBeTruthy();
    expect(site.heard).toEqual([{ error: expect.objectContaining({ code: -1, reason: 'account-not-ready' }) }]);
    vi.useRealTimers();
  });

  it('ignores a sign-in that ends after the request timed out, and cancels its passkey', async () => {
    vi.useFakeTimers();
    const { site, service } = open({ signIn: 'other' }, { decisionMs: 60_000 });
    let finish: (v: Awaited<ReturnType<typeof service.signIn>>) => void = () => undefined;
    vi.spyOn(service, 'signIn').mockReturnValue(new Promise((r) => (finish = r)));
    const cancel = vi.spyOn(service.passkeyPrompt, 'cancel');
    site.ask({ id: 'r1', method: 'getAddress' });
    await settle(400);
    fireEvent.click(screen.getByRole('button', { name: 'Use another wallet' }));
    await settle(61_000);
    expect(site.heard).toEqual([{ error: expect.objectContaining({ reason: 'timeout' }) }]);
    expect(cancel).toHaveBeenCalled();
    finish({ ok: true, address: MOCK_OTHER_WALLET });
    await settle(10);
    expect(screen.getByRole('heading', { name: 'Not confirmed in time' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    vi.useRealTimers();
  });

  it('never lets a slow read for one wallet cover another just chosen', async () => {
    vi.useFakeTimers();
    const { site, service } = open({ signIn: 'other' });
    let finishRead: (v: Awaited<ReturnType<typeof service.walletAddress>>) => void = () => undefined;
    vi.spyOn(service, 'walletAddress').mockReturnValue(new Promise((r) => (finishRead = r)));
    site.ask({ id: 'r1', method: 'getAddress' });
    await settle(100);
    fireEvent.click(screen.getByRole('button', { name: 'Use another wallet' }));
    act(() => service.passkeyPrompt.activate());
    await settle(800);
    // The first wallet's read ends late.
    finishRead({ ok: true, address: MOCK_WALLET });
    await settle(10);
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(site.heard).toEqual([{ result: { address: MOCK_OTHER_WALLET } }]);
    vi.useRealTimers();
  });

  it('reads the wallet again when a sign-in that passed its read over is cancelled', async () => {
    vi.useFakeTimers();
    const { site, service } = open({ signIn: 'other' });
    const read = vi.spyOn(service, 'walletAddress');
    read.mockReturnValueOnce(new Promise(() => undefined));
    site.ask({ id: 'r1', method: 'getAddress' });
    await settle(100);
    fireEvent.click(screen.getByRole('button', { name: 'Use another wallet' }));
    act(() => service.passkeyPrompt.cancel());
    await settle(800);
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(site.heard).toEqual([{ result: { address: MOCK_WALLET } }]);
    vi.useRealTimers();
  });
});

describe('a token call', () => {
  const state = (id: string): Review => {
    const r = CONNECT_STATES.find((s) => s.id === id)?.setup.review;
    if (!r) throw new Error(`no ${id} fixture`);
    return r;
  };

  it('shows what it does: the asset, the amount, where it goes; the call as it is behind a link, with the argument names', async () => {
    vi.useFakeTimers();
    const { site } = open({ review: state('token') });
    site.ask(submitOps());
    await settle(100);
    expect(screen.getByRole('heading', { name: 'Send' })).toBeTruthy();
    expect(document.title).toBe('Send – Manatee Wallet');
    const card = document.querySelector('.callcard.token');
    if (!card) throw new Error('no token card');
    expect(card.querySelector('.asset-name')?.textContent).toBe('USDCcircle.com');
    expect(card.querySelector('.qty')?.textContent).toBe('250.00');
    expect([...card.querySelectorAll('.part > h2')].map((h) => h.textContent)).toEqual(['To']);
    expect(card.querySelector('.addr-text')?.textContent).toBe('GCJUHDGZ6H5BDDMAKMVWOWRMMLA5ZKLZ6NDM3VPKET6ABSJEB6UEGGEU');
    expect(document.querySelector('.under .fee')?.textContent).toMatch(/^Network feeabout /);
    // The call as it is, closed until the link opens it.
    const toggle = screen.getByRole('button', { name: 'Contract call' });
    const raw = document.querySelector<HTMLElement>('.callcard.raw');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe(raw?.id);
    expect(raw?.hidden).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(raw?.hidden).toBe(false);
    expect(raw?.querySelector('.fn')?.textContent).toBe('transfer');
    expect([...(raw?.querySelectorAll('.args > li > .ty') ?? [])].map((t) => t.textContent)).toEqual(['fromAddressYour wallet', 'toAddress', 'amounti128']);
    fireEvent.click(toggle);
    expect(raw?.hidden).toBe(true);
    vi.useRealTimers();
  });

  it('shows an allowance: up to, the spender, when it ends; and in one line while the passkey is asked', async () => {
    vi.useFakeTimers();
    const { site, service } = open({ review: state('token-approve') });
    site.ask(submitOps());
    await settle(100);
    expect(screen.getByRole('heading', { name: 'Allow spending' })).toBeTruthy();
    const card = document.querySelector('.callcard.token');
    expect(card?.querySelector('.qty')?.textContent).toBe('Up to500.00');
    expect([...(card?.querySelectorAll('.part > h2') ?? [])].map((h) => h.textContent)).toEqual(['Spender']);
    expect(card?.querySelector('.fact')?.textContent).toBe('Expiresin about 30 days');
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
    expect(document.querySelector('.callline.token')?.textContent).toBe('Up to 500.00 USDCforCCM5…2IGZ');
    act(() => service.passkeyPrompt.cancel());
    vi.useRealTimers();
  });

  it('says an asset it does not list is unverified in the one line too, after the decision', async () => {
    vi.useFakeTimers();
    open({ review: state('token-passkey-unlisted') }).site.ask(submitOps());
    await settle(100);
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
    expect(document.querySelector('.callline.token')?.textContent).toBe('?Unverified100.00 USDCtoGCJU…GGEU');
    vi.useRealTimers();
  });

  it('shows a muxed address with its account and memo ID, and an unlisted asset with its issuer', async () => {
    vi.useFakeTimers();
    open({ review: state('token-muxed') }).site.ask(submitOps());
    await settle(100);
    const made = document.querySelector('.callcard.token .made');
    expect([...(made?.querySelectorAll('.ty') ?? [])].map((t) => t.textContent)).toEqual(['Account', 'Muxed ID']);
    expect(made?.querySelector('.num')?.textContent).toBe('20481337');
    cleanup();
    open({ review: state('token-unlisted') }).site.ask(submitOps());
    await settle(100);
    const card = document.querySelector('.callcard.token');
    expect(card?.querySelector('.asset-name')?.textContent).toBe('UnverifiedCORAL');
    expect(card?.querySelector('.coin')?.textContent).toBe('?');
    expect([...(card?.querySelectorAll('.part > h2') ?? [])].map((h) => h.textContent)).toEqual(['To']);
    expect(card?.querySelector('.part.apart')?.textContent).toContain('Issuer');
    vi.useRealTimers();
  });

  it('shows a call on a contract the wallet cannot verify as it is', async () => {
    vi.useFakeTimers();
    open({ review: state('token-unverified') }).site.ask(submitOps());
    await settle(100);
    expect(screen.getByRole('heading', { name: 'Contract call' })).toBeTruthy();
    expect(document.querySelector('.callcard.token')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Contract call' })).toBeNull();
    expect(screen.getByText('transfer')).toBeTruthy();
    vi.useRealTimers();
  });
});

describe('the arguments’ names', () => {
  /** A mock wallet whose names come only when the test gives them. */
  class NamesLater extends MockConnectService {
    readonly asked: { call: CallView; give: (names: readonly string[] | null) => void; fail: () => void }[] = [];
    override argumentNames(call: CallView): Promise<readonly string[] | null> {
      return new Promise((resolve, reject) => this.asked.push({ call, give: resolve, fail: () => reject(new Error('unreachable')) }));
    }
  }
  const INNER = (): Review => {
    const r = CONNECT_STATES.find((s) => s.id === 'inner')?.setup.review;
    if (!r) throw new Error('no inner fixture');
    return r;
  };
  function openWith(service: MockConnectService, dev?: ConnectDev) {
    const site = new FakeSite();
    render(
      <I18nProvider locale="en">
        <ConnectApp service={service} transport={site} networkName="Testnet" {...(dev ? { dev } : {})} />
      </I18nProvider>,
    );
    site.ask(submitOps());
    return site;
  }
  /** Each call card's argument labels, the call first, then the calls it makes. */
  const labels = () => [...document.querySelectorAll('.callcard')].map((card) => [...card.querySelectorAll(':scope > .part > .args > li > .ty')].map((t) => t.textContent));
  const POSITIONAL = [
    ['AddressYour wallet', 'i128', 'i128'],
    ['AddressYour wallet', 'Address', 'i128'],
  ];
  const give = async (asked: NamesLater['asked'][number] | undefined, names: readonly string[] | null) => {
    await act(async () => asked?.give(names));
  };

  it('shows the call at once by position, then each call’s names as they come, without holding Confirm back', async () => {
    vi.useFakeTimers();
    const service = new NamesLater(PASSPHRASE, { speed: 0, review: INNER() });
    openWith(service);
    await settle(50);
    expect(labels()).toEqual(POSITIONAL);
    expect(service.asked.map((a) => a.call.fn)).toEqual(['deposit', 'transfer']);
    // Names that come before the button is live do not start its wait again.
    await settle(450);
    await give(service.asked[1], ['from', 'to', 'amount']);
    expect(labels()).toEqual([POSITIONAL[0], ['fromAddressYour wallet', 'toAddress', 'amounti128']]);
    await settle(200);
    const confirm = screen.getByRole('button', { name: 'Confirm with passkey' });
    expect(confirm.getAttribute('aria-disabled')).toBeNull();
    await give(service.asked[0], ['from', 'amount', 'min_shares']);
    expect(labels()).toEqual([
      ['fromAddressYour wallet', 'amounti128', 'min_sharesi128'],
      ['fromAddressYour wallet', 'toAddress', 'amounti128'],
    ]);
    expect(confirm.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(confirm);
    expect(screen.getByText('Confirm with your passkey')).toBeTruthy();
    act(() => service.passkeyPrompt.cancel());
    vi.useRealTimers();
  });

  it('stays by position, with nothing said, when names fail or do not come; Confirm and Reject work meanwhile', async () => {
    vi.useFakeTimers();
    const service = new NamesLater(PASSPHRASE, { speed: 0, review: INNER() });
    const site = openWith(service);
    await settle(50);
    await act(async () => service.asked[0]?.fail());
    await give(service.asked[1], null);
    expect(labels()).toEqual(POSITIONAL);
    expect(document.querySelectorAll('.notice')).toHaveLength(0);
    expect(site.heard).toEqual([]);
    cleanup();
    // Never answered: the passkey signs all the same.
    const waiting = new NamesLater(PASSPHRASE, { speed: 0, review: INNER() });
    const other = openWith(waiting);
    await settle(50);
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
    act(() => waiting.passkeyPrompt.activate());
    await settle(100);
    expect(other.heard).toEqual([{ signed: expect.anything() }, { result: { requestId: 'site-1' } }]);
    cleanup();
    const rejected = openWith(new NamesLater(PASSPHRASE, { speed: 0, review: INNER() }));
    await settle(50);
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(rejected.heard).toEqual([{ error: expect.objectContaining({ code: -4 }) }]);
    vi.useRealTimers();
  });

  it('lets no late answer land: after the call is decided, timed out, or released', async () => {
    vi.useFakeTimers();
    const service = new NamesLater(PASSPHRASE, { speed: 0, review: INNER() });
    openWith(service);
    await settle(50);
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
    act(() => service.passkeyPrompt.activate());
    await settle(100);
    expect(screen.getByRole('heading', { name: 'Confirmed' })).toBeTruthy();
    await give(service.asked[0], ['from', 'amount', 'min_shares']);
    expect(document.querySelector('.callcard')).toBeNull();
    cleanup();
    const slow = new NamesLater(PASSPHRASE, { speed: 0, review: INNER() });
    openWith(slow, { decisionMs: 1_000 });
    await settle(50);
    await settle(1_100);
    expect(screen.getByRole('heading', { name: 'Not confirmed in time' })).toBeTruthy();
    await give(slow.asked[0], ['from', 'amount', 'min_shares']);
    expect(document.querySelector('.callcard')).toBeNull();
    cleanup();
    // The mock wallet's own lookup, released by Reject before it ends: names nothing.
    const state = CONNECT_STATES.find((s) => s.id === 'inner');
    openWith(new MockConnectService(PASSPHRASE, { ...state?.setup, speed: 1 }));
    await settle(800);
    expect(labels()).toEqual(POSITIONAL);
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await settle(1_000);
    expect(labels()).toEqual(POSITIONAL);
    vi.useRealTimers();
  });

  it('names the development states’ calls that have a description, and only those', async () => {
    vi.useFakeTimers();
    const state = CONNECT_STATES.find((s) => s.id === 'inner');
    openWith(new MockConnectService(PASSPHRASE, { ...state?.setup, speed: 1 }));
    await settle(800);
    expect(labels()).toEqual(POSITIONAL);
    await settle(800);
    expect(labels()).toEqual([
      ['fromAddressYour wallet', 'amounti128', 'min_sharesi128'],
      ['fromAddressYour wallet', 'toAddress', 'amounti128'],
    ]);
    cleanup();
    const nested = CONNECT_STATES.find((s) => s.id === 'nested');
    openWith(new MockConnectService(PASSPHRASE, { ...nested?.setup, speed: 1 }));
    await settle(2_000);
    expect(labels()).toEqual([['AddressYour wallet', 'Vec (2)', 'Map (5)', 'bool']]);
    vi.useRealTimers();
  });
});

describe('the authorisation page, what a call does to the wallet’s tokens', () => {
  const show = async (id: string, over: MockConnectSetup = {}) => {
    const state = CONNECT_STATES.find((s) => s.id === id);
    if (!state) throw new Error(`no state ${id}`);
    const opened = open({ ...state.setup, speed: 1, ...over });
    opened.site.ask(submitOps());
    await settle(2000);
    // What the page asks for once the call is on screen.
    await settle(2000);
    return opened;
  };
  const text = () => document.body.textContent ?? '';

  it('shows what leaves and what comes in over the call, and the calls inside only when asked', async () => {
    vi.useFakeTimers();
    await show('swap');
    expect(screen.getByText('\u2212250.00')).toBeTruthy();
    expect(screen.getByText('+28.0652814')).toBeTruthy();
    expect(screen.getAllByText('Estimated')).toHaveLength(1);
    expect(screen.getByText('swap_exact_tokens_for_tokens')).toBeTruthy();
    const toggle = screen.getByRole('button', { name: 'Calls inside (6)' });
    expect(screen.queryByRole('button', { name: /You approve/ })).toBeNull();
    fireEvent.click(toggle);
    const row = screen.getByRole('button', { name: /transfer.*You approve.*XLM/ });
    fireEvent.click(row);
    await settle(2000);
    expect(row.parentElement?.textContent).toMatch(/from.*to.*amount/);
    vi.useRealTimers();
  });

  it('fills an unverified token’s amount in when its decimals come, and only its sign when they do not', async () => {
    vi.useFakeTimers();
    await show('liquidity');
    expect(screen.getByText('Unverified')).toBeTruthy();
    expect(text()).toContain('+1.4363372');
    cleanup();
    await show('liquidity', { decimals: new Map() });
    expect(screen.getByText('+')).toBeTruthy();
    expect(text()).not.toContain('14363372');
    vi.useRealTimers();
  });

  it('shows everything that leaves, and of many unverified tokens coming in a few, saying how many more', async () => {
    vi.useFakeTimers();
    await show('flood');
    const signs = () => [...document.querySelectorAll('.qty b')].map((q) => q.textContent);
    expect(signs()).toEqual(['\u22121,000.00', '+3,000.00', '+4,000.00']);
    fireEvent.click(screen.getByRole('button', { name: '10 more unverified' }));
    await settle(2000);
    expect(signs()).toHaveLength(13);
    vi.useRealTimers();
  });

  it('marks an asset it does not list, whatever its code, and shows its issuer', async () => {
    vi.useFakeTimers();
    await show('bait');
    expect(screen.getByText('+100,000.00').closest('.part')?.textContent).toMatch(/Unverified.*USDC.*Issuer.*GAVPGKMD7GFEV5RT/);
    expect(screen.queryByText('circle.com')).toBeNull();
    vi.useRealTimers();
  });

  it('shows an allowance a call inside gives: how much, who may spend it, until when', async () => {
    vi.useFakeTimers();
    await show('plan');
    expect(screen.getByRole('heading', { name: 'Allow spending' })).toBeTruthy();
    expect(screen.getByText('500.00')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Spender' })).toBeTruthy();
    expect(screen.getByText('in about 30 days')).toBeTruthy();
    vi.useRealTimers();
  });
});

describe('the authorisation page for submitOperations', () => {
  /** A site that acknowledges each hand-over only when the test says so. */
  class AckingSite extends FakeSite {
    readonly waiting: { acknowledge: () => void; fail: () => void }[] = [];
    override handOver(data: unknown) {
      this.hear(data);
      return new Promise<void>((acknowledge, reject) => this.waiting.push({ acknowledge, fail: () => reject(new Error('no acknowledgement')) }));
    }
  }

  function openOps(setup: MockConnectSetup = {}, service = new MockConnectService(PASSPHRASE, { speed: 0, ...setup })) {
    const site = new AckingSite();
    render(
      <I18nProvider locale="en">
        <ConnectApp service={service} transport={site} networkName="Testnet" />
      </I18nProvider>,
    );
    return { service, site };
  }

  /** Asked, reviewed, confirmed with the passkey. */
  async function confirmed(setup: MockConnectSetup = {}) {
    const opened = openOps(setup);
    opened.site.ask(submitOps());
    await settle(100);
    await armed();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
    act(() => opened.service.passkeyPrompt.activate());
    await settle(100);
    return opened;
  }
  const HEX = /^[0-9a-f]{64}$/;
  const HANDED = {
    signed: {
      txHash: expect.stringMatching(HEX),
      hashes: [expect.stringMatching(HEX)],
      firstLedger: 1000,
      maxLedger: 1060,
      authorization: { nonceKey: expect.any(String), expirationLedger: 1060, conclusiveUntilLedger: 1719 },
    },
  };

  it('reads the operation and shows the call as a transaction the wallet sends', async () => {
    vi.useFakeTimers();
    const { site } = openOps();
    site.ask(submitOps());
    await settle(100);
    expect(screen.getByRole('heading', { name: 'Contract call' })).toBeTruthy();
    expect(screen.getByText('deposit')).toBeTruthy();
    expect(site.heard).toEqual([]);
    vi.useRealTimers();
  });

  it('refuses what it does not take before anything is shown, saying why', async () => {
    vi.useFakeTimers();
    for (const [ops, code, reason] of [
      [operations(2), -5, 'unsupported-option'],
      [operations(101), -5, 'unsupported-option'],
      [[], -3, 'invalid-xdr'],
      [[withEntry({ type: 'sourceAccount' })], -3, 'invalid-transaction'],
      [[withEntry({ type: 'address', ...address, signature: scvVec([]) })], -5, 'unsupported-option'],
    ] as const) {
      const { site } = openOps();
      site.ask(submitOps(ops));
      await settle(100);
      expect(site.heard).toEqual([{ error: expect.objectContaining({ code, reason }) }]);
      expect(screen.getByText(reason)).toBeTruthy();
      cleanup();
    }
    vi.useRealTimers();
  });

  it('hands over where to find the outcome, never the envelope, and sends nothing before the site acknowledges', async () => {
    vi.useFakeTimers();
    const { site } = await confirmed({ send: 'hold' });
    expect(screen.getByRole('heading', { name: 'Sending' })).toBeTruthy();
    expect(site.heard).toEqual([HANDED]);
    expect(JSON.stringify(site.heard)).not.toContain('signedTxXdr');
    expect(JSON.stringify(site.heard)).not.toContain(OPERATION);
    expect(site.answered).toBe(false);
    act(() => site.waiting[0]?.acknowledge());
    await settle(100);
    // Held by the network's answer, which has not come: no deadline ends it.
    expect(site.answered).toBe(false);
    expect(screen.getByRole('heading', { name: 'Sending' })).toBeTruthy();
    await settle(5 * 60_000);
    expect(site.answered).toBe(false);
    expect(site.closed).toBe(false);
    vi.useRealTimers();
  });

  it('once the network takes it: answers the site’s requestId, goes back and closes, without waiting for the ledger', async () => {
    vi.useFakeTimers();
    const { site } = await confirmed();
    act(() => site.waiting[0]?.acknowledge());
    await settle(100);
    expect(site.heard).toEqual([HANDED, { result: { requestId: 'site-1' } }]);
    expect(screen.getByRole('heading', { name: 'Confirmed' })).toBeTruthy();
    await settle(2000);
    expect(site.closed).toBe(true);
    vi.useRealTimers();
  });

  it('without a clear answer from the network: answers the site’s requestId, and stays', async () => {
    vi.useFakeTimers();
    const { site } = await confirmed({ send: 'unknown' });
    act(() => site.waiting[0]?.acknowledge());
    await settle(100);
    expect(site.heard).toEqual([HANDED, { result: { requestId: 'site-1' } }]);
    expect(screen.getByRole('heading', { name: 'Not confirmed yet' })).toBeTruthy();
    await settle(5000);
    expect(site.closed).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Back to site.example' }));
    expect(site.closed).toBe(true);
    vi.useRealTimers();
  });

  it('tells a refused send with -2 submission-failed, without the requestId', async () => {
    vi.useFakeTimers();
    const { site } = await confirmed({ send: 'refused' });
    act(() => site.waiting[0]?.acknowledge());
    await settle(100);
    expect(site.heard).toEqual([HANDED, { error: expect.objectContaining({ code: -2, reason: 'submission-failed', ext: ['txBadSeq'] }) }]);
    expect(screen.getByRole('heading', { name: 'Not sent' })).toBeTruthy();
    expect(screen.getByText('The network turned it down. Nothing left your wallet.')).toBeTruthy();
    expect(screen.getByText('txBadSeq')).toBeTruthy();
    await settle(5000);
    expect(site.closed).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Back to site.example' }));
    expect(site.closed).toBe(true);
    vi.useRealTimers();
  });

  it('without the site’s acknowledgement: nothing sent, -1 site-unreachable, and the window stays', async () => {
    vi.useFakeTimers();
    const { site } = await confirmed();
    act(() => site.waiting[0]?.fail());
    await settle(100);
    expect(site.heard).toEqual([HANDED, { error: { code: -1, reason: 'site-unreachable', message: 'The site did not answer, so nothing was sent.' } }]);
    expect(screen.getByRole('heading', { name: 'Not sent' })).toBeTruthy();
    expect(screen.getByText('Nothing was sent.')).toBeTruthy();
    expect(screen.getByText('site-unreachable')).toBeTruthy();
    await settle(5000);
    expect(site.closed).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Back to site.example' }));
    expect(site.closed).toBe(true);
    vi.useRealTimers();
  });

  it('when sending breaks: the requestId once the site holds a hand-over, the wallet’s own error before', async () => {
    vi.useFakeTimers();
    for (const acknowledged of [true, false]) {
      const service = new MockConnectService(PASSPHRASE, { speed: 0 });
      service.sendOperations = async (handOver) => {
        if (acknowledged) await handOver({ txHash: 'aa'.repeat(32), hashes: ['aa'.repeat(32)], firstLedger: 1, maxLedger: 2 });
        throw new Error('a bug');
      };
      const { site } = openOps({}, service);
      site.ask(submitOps());
      await settle(100);
      await armed();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm with passkey' }));
      act(() => service.passkeyPrompt.activate());
      await settle(100);
      act(() => site.waiting[0]?.acknowledge());
      await settle(10);
      if (acknowledged) {
        expect(site.heard.at(-1)).toEqual({ result: { requestId: 'site-1' } });
        expect(screen.getByRole('heading', { name: 'Not confirmed yet' })).toBeTruthy();
      } else {
        expect(site.heard).toEqual([{ error: expect.objectContaining({ code: -1, reason: 'internal-error' }) }]);
      }
      cleanup();
    }
    vi.useRealTimers();
  });
});
