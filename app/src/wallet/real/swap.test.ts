import { afterEach, describe, expect, it, vi } from 'vitest';
import * as chain from '@manatee/chain';
import { scvVoid } from '@manatee/core';
import { PASSKEY_RULE, deferred, signedInWallet } from '../../../test/realWallet';
import { localNetwork, MAINNET, TESTNET } from '../../config/networks';
import { NATIVE } from '../../lib/assets';
import { SWAP_MARGINS } from '../../lib/swapMargin';
import { newPasskeys } from '../createReal';
import { NetworkUnavailable } from '../errors';
import { SAMPLE_CONTRACT, WALLET_ADDRESS } from '../mock/fixtures';
import { MockWalletService } from '../mock/MockWalletService';
import type { PreparedAction, SwapOrder } from '../types';
import { RealWalletService } from './RealWalletService';
import { createDeviceStore, memoryBackend } from './storage/DeviceStore';
import { SAMPLE_SUBMISSIONS } from './storage/samples';

const USDC = TESTNET.assets[0]!.contract;
const XLM = TESTNET.contracts.nativeToken!;
const ROUTE: chain.AquariusRoute = { tokenIn: XLM, tokenOut: USDC, swapsChain: scvVoid, swapsChainXdr: 'AAAAAQ==' };
const REQUEST = { from: NATIVE, to: USDC, amountIn: 5_000_000_000n };
const ORDER: SwapOrder = { ...REQUEST, minOut: 995n, path: { venue: 'aquarius', route: ROUTE } };
const RECORD = SAMPLE_SUBMISSIONS.find((s) => s.ticket.kind === 'swap')!.record;
const PRICE_MOVED = new chain.ContractCallError('swap_chained', 'HostError: Error(Contract, #2006)', []);
const PAUSED = new chain.ContractCallError('swap_chained', 'HostError: Error(Contract, #205)', []);

/** A signed-in wallet with one passkey. */
const wallet = (backend = memoryBackend(), account = WALLET_ADDRESS) => signedInWallet({ backend, account, passkeys: [PASSKEY_RULE] });

/** The network's side of preparing a swap, all well unless a test says otherwise. */
function network() {
  vi.spyOn(chain.RpcClient.prototype, 'getLatestLedger').mockResolvedValue({ sequence: 1000 } as never);
  vi.spyOn(chain, 'inclusionFee').mockResolvedValue(100n);
  const status = vi.spyOn(chain, 'feeAccountStatus').mockReturnValue({ spendable: 20_000_000n } as chain.FeeAccountStatus);
  // As chain records it: a nonce of its own, or the one it takes over, and then no earlier expiry.
  let nonces = 100n;
  const record = vi.spyOn(chain, 'recordAquariusSwap').mockImplementation(async (cfg, { account, replaces, validForLedgers = 120 }) => {
    const { sequence } = await cfg.rpc.getLatestLedger();
    const nonce = replaces?.nonce ?? (nonces += 1n);
    return { account, digest: new Uint8Array(32), recordedAt: sequence, nonce, expiresAt: Math.max(sequence + validForLedgers, replaces?.expirationLedger ?? 0), resourceFee: 150_000n, feeAccount: {} } as chain.UnsignedCall;
  });
  const nonce = vi.spyOn(chain, 'nonceState').mockImplementation(async (cfg, { expirationLedger }) => ((await cfg.rpc.getLatestLedger()).sequence > expirationLedger ? 'expired' : 'unused'));
  vi.spyOn(chain, 'recordAuthorizations').mockReturnValue([]);
  return { status, record, nonce };
}

const watched: (() => void)[] = [];
afterEach(() => watched.splice(0).forEach((stop) => stop()));

async function prepared(service: RealWalletService, order = ORDER): Promise<PreparedAction> {
  const handle = service.prepare({ kind: 'swap', order });
  watched.push(handle.subscribe(() => undefined));
  await vi.waitFor(() => expect(handle.state()).not.toBe('preparing'));
  return handle;
}

/** The passkey signs; what comes after is the test's. */
function passkeySigns(service: RealWalletService) {
  const inner = service as unknown as { startAssertion(): Promise<unknown>; verifiedSignatures(): Promise<unknown> };
  vi.spyOn(inner, 'startAssertion').mockResolvedValue({ ok: true, value: null });
  vi.spyOn(inner, 'verifiedSignatures').mockResolvedValue({ ok: true, signatures: [] });
}

describe('where swaps are available', () => {
  it('follows the network', () => {
    const on = (network: typeof MAINNET) => new RealWalletService({ network, passkeys: newPasskeys(network), store: createDeviceStore(memoryBackend(), network.id) }).canSwap;
    expect(on(MAINNET)).toBe(true);
    expect(on(TESTNET)).toBe(true);
    expect(on({ ...TESTNET, swapVenues: localNetwork(null).swapVenues })).toBe(false);
  });
});

describe('quoting a swap', () => {
  const quote = (amountOut: bigint, resourceFee: bigint | null = 1_000_000n) => ({ ok: true, route: ROUTE, amountIn: REQUEST.amountIn, amountOut, resourceFee }) as const;

  it('asks for the tokens’ contracts, and gives the fee to the next hundredth of an XLM', async () => {
    const { service } = await wallet();
    vi.spyOn(chain, 'inclusionFee').mockResolvedValue(100n);
    const ask = vi.spyOn(chain, 'quoteAquariusSwap').mockResolvedValue(quote(574_313_000n));
    expect(await service.quoteSwap(REQUEST)).toEqual({ ok: true, offer: { ...REQUEST, amountOut: 574_313_000n, feeEstimate: 1_300_000n, path: ORDER.path } });
    expect(ask.mock.calls[0]?.[1]).toEqual({ account: WALLET_ADDRESS, tokenIn: XLM, tokenOut: USDC, amountIn: REQUEST.amountIn });
    ask.mockResolvedValue(quote(574_313_000n, null));
    expect(await service.quoteSwap(REQUEST)).toMatchObject({ offer: { feeEstimate: null } });
  });

  it('says a swap cannot be done, and leaves network trouble to the caller', async () => {
    const { service } = await wallet();
    vi.spyOn(chain, 'inclusionFee').mockResolvedValue(100n);
    const ask = vi.spyOn(chain, 'quoteAquariusSwap').mockResolvedValueOnce({ ok: false, reason: 'insufficient-balance' });
    expect(await service.quoteSwap(REQUEST)).toEqual({ ok: false, reason: 'over-balance' });
    // One stroop: less any margin it would be nothing at all.
    for (const margin of SWAP_MARGINS) {
      service.setSwapMargin(margin);
      ask.mockResolvedValueOnce(quote(1n)).mockResolvedValueOnce(quote(2n));
      expect(await service.quoteSwap(REQUEST)).toEqual({ ok: false, reason: 'cannot-swap' });
      expect(await service.quoteSwap(REQUEST)).toMatchObject({ ok: true });
      expect([1n, 2n].map((amount) => chain.minimumReceived(amount, margin))).toEqual([0n, 1n]);
    }
    ask.mockRejectedValueOnce(new chain.NetworkError('offline'));
    await expect(service.quoteSwap(REQUEST)).rejects.toBeInstanceOf(NetworkUnavailable);
    await expect(service.quoteSwap({ ...REQUEST, to: WALLET_ADDRESS })).rejects.toThrow('not listed');
  });

  it('can be abandoned, which is not network trouble', async () => {
    const { service } = await wallet();
    const fee = vi.spyOn(chain, 'inclusionFee');
    const ask = vi.spyOn(chain, 'quoteAquariusSwap').mockImplementation(async (_, { signal }) => {
      abandoned.abort();
      signal?.throwIfAborted();
      return quote(1_000n);
    });
    const abandoned = new AbortController();
    await expect(service.quoteSwap(REQUEST, abandoned.signal)).rejects.toBe(abandoned.signal.reason);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(fee).not.toHaveBeenCalled();
    // While the last of it is asked for.
    const late = new AbortController();
    ask.mockResolvedValue(quote(1_000n));
    fee.mockImplementation(async () => (late.abort(), 100n));
    await expect(service.quoteSwap(REQUEST, late.signal)).rejects.toMatchObject({ name: 'AbortError' });

    const mock = new MockWalletService({ speed: 0, setup: { signedIn: true } });
    const left = new AbortController();
    const answer = mock.quoteSwap(REQUEST, left.signal);
    left.abort();
    await expect(answer).rejects.toBe(left.signal.reason);
  });

  it('keeps the margin chosen on the device, for the next visit and any wallet', async () => {
    const backend = memoryBackend();
    const { service } = await wallet(backend);
    expect(service.swapMargin()).toBe(50);
    service.setSwapMargin(100);
    expect(service.swapMargin()).toBe(100);
    expect(backend.dump()['manatee-wallet:testnet:swapMargin']).toBe('{"v":2,"data":100}');
    expect((await wallet(backend, SAMPLE_CONTRACT)).service.swapMargin()).toBe(100);
  });

  it('takes 0.5% for anything stored that is not one of the choices', async () => {
    for (const data of [0, 51, 5000, '100', null, [100]]) {
      const backend = memoryBackend({ 'manatee-wallet:testnet:swapMargin': JSON.stringify({ v: 2, data }) });
      expect((await wallet(backend)).service.swapMargin(), JSON.stringify(data)).toBe(50);
    }
  });

  it('keeps the choice for the visit where storage is blocked', async () => {
    const backend = { ...memoryBackend(), set: () => { throw new Error('blocked'); } };
    const { service } = await wallet(backend);
    service.setSwapMargin(10);
    expect(service.swapMargin()).toBe(10);
  });
});

describe('how much worse the rate is than a small swap’s', () => {
  const offer = { ...REQUEST, amountIn: 1_000n, amountOut: 900n, feeEstimate: null, path: ORDER.path };
  const small = (amountOut: bigint, amountIn = 10n) => ({ ok: true, route: ROUTE, amountIn, amountOut, resourceFee: null }) as const;
  const refused = { ok: false, reason: 'refused' } as const;
  const offline = () => new chain.NetworkError('offline');

  /** The two references: by the offer's own route, and by the best one for the small amount. */
  async function asking() {
    const { service } = await wallet();
    return { service, own: vi.spyOn(chain, 'quoteAquariusRoute'), best: vi.spyOn(chain, 'quoteAquariusSwap') };
  }

  it('is by a hundredth of the amount, or the least there is', async () => {
    const { service, own, best } = await asking();
    own.mockResolvedValueOnce(small(10n));
    best.mockResolvedValueOnce(small(10n));
    expect(await service.getPriceImpact(offer)).toBe(0.1);
    expect(own.mock.calls[0]?.[1]).toEqual({ account: WALLET_ADDRESS, route: ROUTE, amountIn: 10n });
    expect(best.mock.calls[0]?.[1]).toEqual({ account: WALLET_ADDRESS, tokenIn: XLM, tokenOut: USDC, amountIn: 10n });
    own.mockResolvedValueOnce(small(1n, 1n));
    best.mockResolvedValueOnce(small(1n, 1n));
    await service.getPriceImpact({ ...offer, amountIn: 7n });
    expect([own.mock.calls[1]?.[1].amountIn, best.mock.calls[1]?.[1].amountIn]).toEqual([1n, 1n]);
  });

  it.each([
    { what: 'another route brings more', own: small(10n), best: small(12n), impact: 0.25 },
    { what: 'the offer’s own brings more', own: small(12n), best: small(10n), impact: 0.25 },
    { what: 'the path API does not answer', own: small(10n), best: offline(), impact: 0.1 },
    { what: 'the path API knows no route', own: small(10n), best: refused, impact: 0.1 },
    { what: 'the offer’s own cannot be had', own: refused, best: small(10n), impact: 0.1 },
    { what: 'neither can be had', own: offline(), best: offline(), impact: null },
    { what: 'neither works', own: refused, best: refused, impact: null },
  ])('is by whichever brings more: $what', async (given) => {
    const { service, own, best } = await asking();
    for (const [ask, answer] of [[own, given.own], [best, given.best]] as const) {
      if (answer instanceof Error) ask.mockRejectedValue(answer);
      else ask.mockResolvedValue(answer);
    }
    expect(await service.getPriceImpact(offer)).toBe(given.impact);
  });

  it('asks for both at the same time', async () => {
    const { service, own, best } = await asking();
    const [first, second] = [deferred<chain.AquariusQuote>(), deferred<chain.AquariusQuote>()];
    own.mockReturnValue(first.promise);
    best.mockReturnValue(second.promise);
    const impact = service.getPriceImpact(offer);
    expect([own.mock.calls.length, best.mock.calls.length]).toEqual([1, 1]);
    second.finish(small(12n));
    first.finish(small(10n));
    expect(await impact).toBe(0.25);
  });
});

describe('preparing a swap for the passkey', () => {
  it('records it for 24 ledgers, by the passkey’s rule, from the fee account', async () => {
    const { service } = await wallet();
    const { record } = network();
    const read = vi.spyOn(chain, 'readClassicAccount');
    expect((await prepared(service)).state()).toBe('ready');
    const session = await service.getSession();
    // What it was recorded with says whether the fee account can pay: it is not read again.
    expect(read).not.toHaveBeenCalled();
    expect(record.mock.calls[0]?.[1]).toEqual({ source: session?.feeAccount, account: WALLET_ADDRESS, ruleId: 7, route: ROUTE, amountIn: REQUEST.amountIn, minOut: 995n, validForLedgers: 24 });
  });

  it('says why it cannot be signed, and does not try again by itself', async () => {
    for (const [error, problem] of [[PRICE_MOVED, 'price-moved'], [PAUSED, 'cannot-swap']] as const) {
      const { service } = await wallet();
      const { record } = network();
      record.mockRejectedValue(error);
      const handle = await prepared(service);
      expect(handle.state()).toBe('refused');
      expect(handle.problem?.()).toEqual({ kind: problem });
      expect(record).toHaveBeenCalledTimes(1);
      vi.restoreAllMocks();
    }
  });

  it('treats a fee over the limit, a network that is down and a low fee balance as a send does', async () => {
    const { service } = await wallet();
    const { record, status } = network();
    record.mockRejectedValueOnce(new chain.FeeTooHighError(3n, 2n));
    expect((await prepared(service)).problem?.()).toEqual({ kind: 'fee-too-high', fee: 3n, limit: 2n });
    record.mockRejectedValueOnce(new chain.NetworkError('offline'));
    expect((await prepared(service, { ...ORDER, minOut: 994n })).state()).toBe('unavailable');
    status.mockReturnValue({ spendable: 1n } as chain.FeeAccountStatus);
    expect((await prepared(service, { ...ORDER, minOut: 993n })).state()).toBe('fee-short');
  });

  it('refuses a route for other assets than the ones shown', async () => {
    const { service } = await wallet();
    const { record } = network();
    expect((await prepared(service, { ...ORDER, path: { venue: 'aquarius', route: { ...ROUTE, tokenOut: XLM } } })).state()).toBe('refused');
    expect(record).not.toHaveBeenCalled();
  });
});

describe('after the passkey', () => {
  it('stores a ticket with both assets and the amount before anything is sent, and prepares no other', async () => {
    const { service, store } = await wallet();
    const { record } = network();
    passkeySigns(service);
    const complete = vi.spyOn(chain, 'completeContractCall').mockResolvedValue({ record: RECORD } as chain.PreparedCall);
    await prepared(service);
    const ticket = { kind: 'swap', venue: 'aquarius', hash: RECORD.hash, authExpiresAtLedger: RECORD.authExpirationLedger, from: { code: 'XLM' }, to: { id: USDC, code: 'USDC' }, amountIn: '5000000000' };
    expect(await service.confirmSwap(ORDER)).toEqual({ ok: true, value: ticket });
    expect(complete.mock.calls[0]?.[3]).toMatchObject({ label: 'swap' });
    expect(await store.read('submissions')).toMatchObject([{ ticket, walletAddress: WALLET_ADDRESS }]);
    expect(await service.getPendingSubmission()).toEqual(ticket);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('says when the price moved meanwhile, and lets one for a lower minimum be signed at once', async () => {
    const { service, store } = await wallet();
    network();
    passkeySigns(service);
    vi.spyOn(chain, 'completeContractCall').mockRejectedValue(PRICE_MOVED);
    await prepared(service);
    expect(await service.confirmSwap(ORDER)).toEqual({ ok: false, reason: 'price-moved' });
    expect(await store.read('submissions')).toBeNull();
    expect((await prepared(service, { ...ORDER, minOut: 900n })).state()).toBe('ready');
  });

  it('says when the passkey took longer than what it signed is valid, however that shows, and has the same swap ready again', async () => {
    for (const [error, sequence] of [
      // Seen before anything is simulated; or only by a simulation, or an RPC server, a ledger later.
      [new chain.AuthorizationExpiredError(1024), 1000],
      [new chain.ContractCallError('swap_chained', 'HostError: Error(Auth, InvalidInput)', []), 1023],
      [new chain.NetworkError('timeout'), 1030],
    ] as const) {
      const { service } = await wallet();
      network();
      passkeySigns(service);
      vi.spyOn(chain, 'completeContractCall').mockRejectedValue(error);
      await prepared(service);
      vi.mocked(chain.RpcClient.prototype.getLatestLedger).mockResolvedValue({ sequence } as never);
      expect(await service.confirmSwap(ORDER)).toEqual({ ok: false, reason: 'too-late' });
      expect((await prepared(service)).state()).toBe('ready');
      vi.restoreAllMocks();
    }
  });

  it('is not taken for that while there is time left', async () => {
    const { service } = await wallet();
    const { nonce } = network();
    passkeySigns(service);
    vi.spyOn(chain, 'completeContractCall').mockRejectedValue(PAUSED);
    await prepared(service);
    vi.mocked(chain.RpcClient.prototype.getLatestLedger).mockResolvedValue({ sequence: 1022 } as never);
    expect(await service.confirmSwap(ORDER)).toEqual({ ok: false, reason: 'cannot-swap' });
    // Asked together with the nonce: from ledger 1023 on, the next one is past the last the swap could be in.
    expect(nonce.mock.calls[0]?.[1]).toEqual({ account: WALLET_ADDRESS, nonce: 101n, expirationLedger: 1022 });
  });

  it('records nothing while the passkey is asked for', async () => {
    const { service } = await wallet();
    const { record } = network();
    const answer = deferred<unknown>();
    vi.spyOn(service as unknown as { startAssertion(): Promise<unknown> }, 'startAssertion').mockReturnValue(answer.promise);
    const handle = await prepared(service);
    const confirming = service.confirmSwap(ORDER);
    handle.refresh();
    await Promise.resolve();
    expect(record).toHaveBeenCalledTimes(1);
    answer.finish('cancelled');
    expect(await confirming).toEqual({ ok: false, reason: 'cancelled' });
    handle.refresh();
    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(2));
  });

  it('takes a transaction refused as too late for expired, once its last ledger shows it was not taken before', async () => {
    const submission = { ...SAMPLE_SUBMISSIONS.find((s) => s.ticket.kind === 'swap')!, walletAddress: WALLET_ADDRESS };
    const { ticket, record } = submission;
    const { hash } = record;
    const refused = { status: 'failed', hash, ledger: null, codes: ['txTooLate'], feeCharged: null, events: [] } as const;
    for (const [seen, said] of [
      [{ status: 'expired', hash }, { status: 'expired' }],
      [{ status: 'confirmed', hash, ledger: 1011, feeCharged: 120n, returnValue: { type: 'u128', value: 5n } }, { status: 'confirmed', hash, fee: 120n, received: 5n }],
    ] as const) {
      const { service, store } = await wallet();
      await store.write('submissions', [submission]);
      vi.spyOn(chain, 'recordAuthorizations').mockReturnValue([]);
      vi.spyOn(chain, 'submitRecord').mockResolvedValue({ record, outcome: refused });
      vi.spyOn(chain, 'checkRecord').mockResolvedValueOnce({ status: 'pending', hash }).mockRejectedValueOnce(new chain.NetworkError('offline')).mockResolvedValue(seen);
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      try {
        const outcome = service.waitForSubmission(ticket);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(await outcome).toEqual(said);
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('gives what arrived, and why a swap failed where the network says', async () => {
    const submission = { ...SAMPLE_SUBMISSIONS.find((s) => s.ticket.kind === 'swap')!, walletAddress: WALLET_ADDRESS };
    const { ticket, record } = submission;
    const { hash } = record;
    const failed = { status: 'failed', hash, ledger: 1001, codes: ['txFailed'], feeCharged: 100n, events: [] } as const;
    for (const [outcome, said] of [
      [{ status: 'confirmed', hash, ledger: 1001, feeCharged: 120n, returnValue: { type: 'u128', value: 574_083_000n } }, { status: 'confirmed', hash, fee: 120n, received: 574_083_000n }],
      [{ status: 'confirmed', hash, ledger: 1001, feeCharged: 120n, returnValue: null }, { status: 'confirmed', hash, fee: 120n }],
      [failed, { status: 'failed' }],
    ] as const) {
      const { service, store } = await wallet();
      await store.write('submissions', [submission]);
      vi.spyOn(chain, 'recordAuthorizations').mockReturnValue([]);
      vi.spyOn(chain, 'submitRecord').mockResolvedValue({ record, outcome });
      expect(await service.waitForSubmission(ticket)).toEqual(said);
    }
    const { service, store } = await wallet();
    await store.write('submissions', [submission]);
    vi.spyOn(chain, 'recordAuthorizations').mockReturnValue([]);
    vi.spyOn(chain, 'submitRecord').mockResolvedValue({ record, outcome: failed });
    vi.spyOn(chain, 'aquariusPriceMoved').mockReturnValue(true);
    expect(await service.waitForSubmission(ticket)).toEqual({ status: 'failed', reason: 'price-moved' });
  });
});

describe('a swap in the place of the last one signed', () => {
  const KEY = 'manatee-wallet:testnet:signedSwaps';
  const submission = { ...SAMPLE_SUBMISSIONS.find((x) => x.ticket.kind === 'swap')!, walletAddress: WALLET_ADDRESS };
  const { ticket, record: RECORDED } = submission;
  const replacesOf = (record: ReturnType<typeof network>['record']) => record.mock.calls.map(([, params]) => params.replaces);
  const failedOnLedger = (events: string[] = []): chain.Outcome => ({ status: 'failed', hash: RECORDED.hash, ledger: 1005, codes: ['txFailed'], feeCharged: 100n, events });

  /** Signed and stored as nonce 101, valid until 1024; the network's answer to it is the test's. */
  async function signed(backend = memoryBackend()) {
    const made = await wallet(backend);
    const net = network();
    passkeySigns(made.service);
    vi.spyOn(chain, 'completeContractCall').mockResolvedValue({ record: RECORDED } as chain.PreparedCall);
    vi.mocked(chain.recordAuthorizations).mockReturnValue([{ account: WALLET_ADDRESS, nonce: 101n, expirationLedger: 1024 }]);
    await prepared(made.service);
    expect((await made.service.confirmSwap(ORDER)).ok).toBe(true);
    const submits = vi.spyOn(chain, 'submitRecord');
    const ends = (outcome: chain.Outcome) => {
      submits.mockResolvedValue({ record: RECORDED, outcome });
      return made.service.waitForSubmission(ticket);
    };
    watched.splice(0).forEach((stop) => stop());
    return { ...made, ...net, ends, backend };
  }

  it('signed and not sent: tried again at once, on the same nonce, for the same swap or another', async () => {
    const { service } = await wallet();
    const { record } = network();
    passkeySigns(service);
    vi.spyOn(chain, 'completeContractCall').mockRejectedValue(new chain.NetworkError('offline'));
    const handle = await prepared(service);
    expect(await service.confirmSwap(ORDER)).toEqual({ ok: false, reason: 'network' });
    await vi.waitFor(() => expect(handle.state()).toBe('ready'));
    ledger(1003);
    expect((await prepared(service, { ...ORDER, minOut: 900n })).state()).toBe('ready');
    expect((await prepared(service, { ...ORDER, amountIn: 1n })).state()).toBe('ready');
    const taken = { nonce: 101n, expirationLedger: 1024 };
    expect(replacesOf(record)).toEqual([undefined, taken, taken, taken]);
  });

  it('is remembered from the moment the passkey signed, before anything is sent', async () => {
    const { service, store } = await wallet();
    network();
    passkeySigns(service);
    let seen: unknown;
    vi.spyOn(chain, 'completeContractCall').mockImplementation(async () => {
      seen = await store.read('signedSwaps');
      throw new chain.NetworkError('offline');
    });
    await prepared(service);
    expect(await store.read('signedSwaps')).toBeNull();
    await service.confirmSwap(ORDER);
    expect(seen).toEqual([{ walletAddress: WALLET_ADDRESS, nonce: '101', expirationLedger: 1024 }]);
  });

  it('failed on the ledger for its price: the next one has its nonce and a later expiry, also after a reload, and is remembered in turn', async () => {
    const { ends, backend } = await signed();
    vi.spyOn(chain, 'aquariusPriceMoved').mockImplementation((failure) => (failure as { status?: string }).status === 'failed');
    expect(await ends(failedOnLedger())).toEqual({ status: 'failed', reason: 'price-moved' });
    ledger(1010);
    const { service, store } = await wallet(backend);
    passkeySigns(service);
    const record = vi.mocked(chain.recordAquariusSwap);
    record.mockClear();
    await prepared(service);
    expect(replacesOf(record)).toEqual([{ nonce: 101n, expirationLedger: 1024 }]);
    expect((await service.confirmSwap(ORDER)).ok).toBe(true);
    expect(await store.read('signedSwaps')).toEqual([{ walletAddress: WALLET_ADDRESS, nonce: '101', expirationLedger: 1034 }]);
  });

  it('confirmed: nothing is remembered, and the next one has a nonce of its own', async () => {
    const { service, record, ends, backend } = await signed();
    expect(await ends({ status: 'confirmed', hash: RECORDED.hash, ledger: 1002, feeCharged: 120n, returnValue: null })).toMatchObject({ status: 'confirmed' });
    expect(backend.get(KEY)).toBeNull();
    record.mockClear();
    await prepared(service);
    expect(replacesOf(record)).toEqual([undefined]);
  });

  it('expired before the next is recorded: forgotten, with a fresh nonce', async () => {
    const { service, record, nonce, ends, backend } = await signed();
    await ends(failedOnLedger());
    nonce.mockResolvedValue('expired');
    record.mockClear();
    await prepared(service, { ...ORDER, minOut: 900n });
    expect(replacesOf(record)).toEqual([undefined]);
    expect(backend.get(KEY)).toBeNull();
  });

  it.each([
    { what: 'it failed, and was sent again by someone else', ending: failedOnLedger() },
    { what: 'its confirmation was never seen', ending: { status: 'no-answer', hash: RECORDED.hash, error: 'timeout' } as chain.Outcome },
  ])('used before the next is recorded ($what): said, also after a reload, and nothing is recorded until the person knows', async ({ ending }) => {
    const { nonce, ends, backend } = await signed();
    await ends(ending);
    const { service, store } = await wallet(backend);
    passkeySigns(service);
    vi.spyOn(chain, 'readBalances').mockResolvedValue({ account: null, tokens: new Map(), lines: new Map(), latestLedger: 1000, accountModified: 1 });
    await service.getBalances();
    nonce.mockResolvedValue('used');
    const record = vi.mocked(chain.recordAquariusSwap);
    record.mockClear();
    // Whichever swap is prepared, and however often: none could miss it.
    for (const minOut of [995n, 900n]) {
      const handle = await prepared(service, { ...ORDER, minOut });
      expect(handle.state()).toBe('refused');
      expect(handle.problem?.()).toEqual({ kind: 'earlier-swap' });
      expect(await service.confirmSwap({ ...ORDER, minOut })).toEqual({ ok: false, reason: 'cancelled' });
    }
    expect((service as unknown as { startAssertion: unknown }).startAssertion).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    // It moved money after all.
    expect(service.lastBalances()).toBeNull();

    watched.splice(0).forEach((stop) => stop());
    service.earlierSwapSeen();
    expect(await store.read('signedSwaps')).toBeNull();
    expect((await prepared(service)).state()).toBe('ready');
    expect(replacesOf(record)).toEqual([undefined]);
  });

  it('found used at a later preparation: what was ready is no longer offered', async () => {
    const { service, nonce, ends } = await signed();
    await ends(failedOnLedger());
    const order = { ...ORDER, minOut: 900n };
    const handle = await prepared(service, order);
    expect(handle.state()).toBe('ready');
    vi.mocked((service as unknown as { startAssertion: () => unknown }).startAssertion).mockClear();
    nonce.mockResolvedValue('used');
    handle.refresh();
    await vi.waitFor(() => expect(handle.problem?.()).toEqual({ kind: 'earlier-swap' }));
    expect(await service.confirmSwap(order)).toEqual({ ok: false, reason: 'cancelled' });
    expect((service as unknown as { startAssertion: unknown }).startAssertion).not.toHaveBeenCalled();
  });

  it.each([
    { how: 'the events say so', said: true, state: 'unused' },
    { how: 'the RPC gives no events, and the nonce is used', said: false, state: 'used' },
  ] as const)('fails because the earlier one went through ($how): on the ledger, or after the passkey', async ({ said, state }) => {
    vi.spyOn(chain, 'nonceAlreadyUsed').mockReturnValue(said);
    const { nonce, ends, backend } = await signed();
    nonce.mockResolvedValue(state);
    expect(await ends(failedOnLedger())).toEqual({ status: 'failed', reason: 'earlier-swap' });
    expect(backend.get(KEY)).toBeNull();

    const { service, store } = await wallet();
    passkeySigns(service);
    nonce.mockResolvedValue('unused');
    await prepared(service);
    nonce.mockResolvedValue(state);
    vi.mocked(chain.completeContractCall).mockRejectedValue(PAUSED);
    expect(await service.confirmSwap(ORDER)).toEqual({ ok: false, reason: 'earlier-swap' });
    expect(await store.read('signedSwaps')).toBeNull();
  });

  it('fails after the passkey because the earlier one went through: known before the next is prepared, which then has a nonce of its own', async () => {
    const { service, record, nonce } = await signed();
    const handle = await prepared(service, { ...ORDER, minOut: 900n });
    const problems: unknown[] = [];
    watched.push(handle.subscribe(() => problems.push(handle.problem?.())));
    record.mockClear();
    // Only the first to ask is answered at once.
    nonce.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve('used'), 5))).mockResolvedValueOnce('used');
    vi.mocked(chain.completeContractCall).mockRejectedValue(PAUSED);
    expect(await service.confirmSwap({ ...ORDER, minOut: 900n })).toEqual({ ok: false, reason: 'earlier-swap' });
    await vi.waitFor(() => expect(handle.state()).toBe('ready'));
    expect(problems).not.toContainEqual({ kind: 'earlier-swap' });
    expect(new Set(replacesOf(record))).toEqual(new Set([undefined]));
  });

  it('failed for another reason: said, whether or not the nonce can be read', async () => {
    const { nonce, ends } = await signed();
    nonce.mockRejectedValue(new chain.NetworkError('offline'));
    expect(await ends(failedOnLedger())).toEqual({ status: 'failed' });
  });

  it('does not start the passkey with a swap prepared before another tab signed one', async () => {
    const backend = memoryBackend();
    const { service } = await wallet(backend);
    const { record } = network();
    passkeySigns(service);
    const handle = await prepared(service);
    const swap = { walletAddress: WALLET_ADDRESS, nonce: '7', expirationLedger: 1020 };
    backend.set(KEY, JSON.stringify({ v: 2, data: [swap] }));
    expect(await service.confirmSwap(ORDER)).toEqual({ ok: false, reason: 'cancelled' });
    expect((service as unknown as { startAssertion: unknown }).startAssertion).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(handle.state()).toBe('ready'));
    expect(replacesOf(record)).toEqual([undefined, { nonce: 7n, expirationLedger: 1020 }]);
  });
});

const ledger = (sequence: number) => vi.mocked(chain.RpcClient.prototype.getLatestLedger).mockResolvedValue({ sequence } as never);

describe('any other action signed and not sent', () => {
  it('is held back until its authorisation has expired', async () => {
    const { service } = await wallet();
    network();
    passkeySigns(service);
    vi.spyOn(chain, 'recordContractCall').mockResolvedValue({ digest: new Uint8Array(32), recordedAt: 1000, nonce: 1n, expiresAt: 1120, resourceFee: 1n, feeAccount: {} } as chain.UnsignedCall);
    vi.spyOn(chain, 'completeContractCall').mockRejectedValue(new chain.NetworkError('offline'));
    const quote = { move: 5n, sendToFeeAccount: null, feeNow: 0n, feeAfter: 5n, walletNow: 9n, walletAfter: 4n };
    const top = async () => {
      const handle = service.prepare({ kind: 'top-up', quote });
      watched.push(handle.subscribe(() => undefined));
      await vi.waitFor(() => expect(handle.state()).not.toBe('preparing'));
      return handle;
    };
    await top();
    expect(await service.confirmTopUp(quote)).toEqual({ ok: false, reason: 'network' });
    const held = await top();
    expect(held.problem?.()).toEqual({ kind: 'signed-not-sent' });
    ledger(1121);
    held.retry();
    await vi.waitFor(() => expect(held.state()).toBe('ready'));
    expect(service['store'].readNow('signedSwaps')).toBeNull();
  });
});
