import { describe, expect, it, vi } from 'vitest';
import * as chain from '@manatee/chain';
import { scvVoid } from '@manatee/core';
import { deferred, signedInWallet } from '../../../test/realWallet';
import { localNetwork, MAINNET, TESTNET } from '../../config/networks';
import { NATIVE } from '../../lib/assets';
import { SWAP_MARGINS } from '../../lib/swapMargin';
import { newPasskeys } from '../createReal';
import { NetworkUnavailable } from '../errors';
import { SAMPLE_CONTRACT, WALLET_ADDRESS } from '../mock/fixtures';
import { MockWalletService } from '../mock/MockWalletService';
import type { SwapPath } from '../types';
import { RealWalletService } from './RealWalletService';
import { createDeviceStore, memoryBackend } from './storage/DeviceStore';

const USDC = TESTNET.assets[0]!.contract;
const XLM = TESTNET.contracts.nativeToken!;
const ROUTE: chain.AquariusRoute = { tokenIn: XLM, tokenOut: USDC, swapsChain: scvVoid, swapsChainXdr: 'AAAAAQ==' };
const REQUEST = { from: NATIVE, to: USDC, amountIn: 5_000_000_000n };
const PATH: SwapPath = { venue: 'aquarius', route: ROUTE };

const wallet = (backend = memoryBackend(), account = WALLET_ADDRESS) => signedInWallet({ backend, account });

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
    expect(await service.quoteSwap(REQUEST)).toEqual({ ok: true, offer: { ...REQUEST, amountOut: 574_313_000n, feeEstimate: 1_300_000n, path: PATH } });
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
  const offer = { ...REQUEST, amountIn: 1_000n, amountOut: 900n, feeEstimate: null, path: PATH };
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
