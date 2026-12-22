import { describe, expect, it, vi } from 'vitest';
import * as chain from '@manatee/chain';
import { scvVoid } from '@manatee/core';
import { SAMPLE_CONTRACT, WALLET_ADDRESS } from '../mock/fixtures';
import type { SwapPath } from '../types';
import { PreparationRefused } from './preparations';
import { bestQuote, quoteAt, receivedAt, recordAt, swapProblem, type VenueQuote } from './swapVenues';

const CFG = {} as chain.ChainConfig;
const [TOKEN_IN, TOKEN_OUT] = [WALLET_ADDRESS, SAMPLE_CONTRACT];
const ROUTE: chain.AquariusRoute = { tokenIn: TOKEN_IN, tokenOut: TOKEN_OUT, swapsChain: scvVoid, swapsChainXdr: 'AAAAAQ==' };
const PATH: SwapPath = { venue: 'aquarius', route: ROUTE };
const PRICE_MOVED = new chain.ContractCallError('swap_chained', 'HostError: Error(Contract, #2006)', []);
const PAUSED = new chain.ContractCallError('swap_chained', 'HostError: Error(Contract, #205)', []);
const cannot: VenueQuote = { ok: false, reason: 'cannot-swap' };
const over: VenueQuote = { ok: false, reason: 'over-balance' };

describe('choosing among what the venues offer', () => {
  const offer = (amountOut: bigint): VenueQuote => ({ ok: true, path: PATH, amountIn: 5n, amountOut, resourceFee: null });

  it('takes the one that brings the most, the first of equals, and passes over the ones that cannot', () => {
    const first = offer(20n);
    expect(bestQuote([offer(10n), cannot, first, offer(20n), offer(5n)])).toBe(first);
    expect(bestQuote([cannot, offer(1n)])).toEqual(offer(1n));
  });

  it('says why there is none, a balance too low first', () => {
    expect(bestQuote([cannot, over])).toEqual(over);
    expect(bestQuote([cannot])).toEqual(cannot);
    expect(bestQuote([])).toEqual(cannot);
  });
});

describe('at Aquarius', () => {
  it('a quote says that it cannot be had, or is over the balance, and leaves network trouble to the caller', async () => {
    const ask = vi.spyOn(chain, 'quoteAquariusSwap');
    const quote = () => quoteAt(CFG, 'aquarius', { account: 'C', tokenIn: TOKEN_IN, tokenOut: TOKEN_OUT, amountIn: 5n });
    for (const [reason, said] of [['no-route', cannot], ['refused', cannot], ['insufficient-balance', over]] as const) {
      ask.mockResolvedValueOnce({ ok: false, reason });
      expect(await quote()).toEqual(said);
    }
    ask.mockRejectedValueOnce(new chain.AquariusRouteError('a route to elsewhere'));
    expect(await quote()).toEqual(cannot);
    ask.mockResolvedValueOnce({ ok: true, route: ROUTE, amountIn: 5n, amountOut: 4n, resourceFee: 1n });
    expect(await quote()).toEqual({ ok: true, path: PATH, amountIn: 5n, amountOut: 4n, resourceFee: 1n });
    const offline = new chain.NetworkError('offline');
    ask.mockRejectedValueOnce(offline);
    await expect(quote()).rejects.toBe(offline);
  });

  it('a swap is recorded only for the assets shown, and refused with why', async () => {
    const record = vi.spyOn(chain, 'recordAquariusSwap').mockResolvedValue({ nonce: 1n } as chain.UnsignedCall);
    const params = { source: 'G', account: 'C', ruleId: 7, amountIn: 5n, minOut: 4n, validForLedgers: 24 };
    const at = (tokenOut = TOKEN_OUT) => recordAt(CFG, PATH, { ...params, tokenIn: TOKEN_IN, tokenOut });
    expect(await at()).toEqual({ nonce: 1n });
    expect(record).toHaveBeenCalledWith(CFG, { ...params, route: ROUTE });
    record.mockClear();
    await expect(at(TOKEN_IN)).rejects.toThrow('other assets');
    expect(record).not.toHaveBeenCalled();

    record.mockRejectedValueOnce(PRICE_MOVED);
    const refused: unknown = await at().catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PreparationRefused);
    expect(refused).toMatchObject({ problem: { kind: 'price-moved' }, cause: PRICE_MOVED });
    const offline = new chain.NetworkError('offline');
    record.mockRejectedValueOnce(offline);
    await expect(at()).rejects.toBe(offline);
  });

  it('tells a price that moved from a swap that cannot be made, and neither from anything else', () => {
    for (const [error, problem] of [
      [PRICE_MOVED, 'price-moved'],
      [PAUSED, 'cannot-swap'],
      [new chain.AuthorizationMismatchError('sub-invocations'), 'cannot-swap'],
      [new chain.ForeignAuthorizationError(WALLET_ADDRESS), 'cannot-swap'],
      [new chain.NetworkError('offline'), null],
      [new chain.FeeTooHighError(3n, 2n), null],
      [new chain.AuthorizationExpiredError(1024), null],
    ] as const) {
      expect(swapProblem('aquarius', error), error.message).toBe(problem);
    }
  });

  it('reads what arrived from the outcome, where the network says', () => {
    const confirmed = { status: 'confirmed', hash: 'ab', ledger: 1001, feeCharged: 120n } as const;
    expect(receivedAt('aquarius', { ...confirmed, returnValue: { type: 'u128', value: 5n } })).toBe(5n);
    expect(receivedAt('aquarius', { ...confirmed, returnValue: null })).toBeNull();
  });
});
