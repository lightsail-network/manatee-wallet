import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { AppProviders } from '../../app/App';
import { xlm } from '../../lib/amount';
import { NATIVE } from '../../lib/assets';
import { MockScanner } from '../../device/MockScanner';
import { MockWalletService } from '../../wallet/mock/MockWalletService';
import type { SwapConfirmation, SwapOffer } from '../../wallet/types';
import { changeQuotes, fakePreparation } from '../../../test/fakes';
import { SwapFlowProvider, useSwapFlow } from './swapFlow';
import { useSwapReview } from './useSwapReview';

const POLL_MS = 1_000;
/** How often the quote is asked again. */
const QUOTE_MS = 2 * POLL_MS;
const ASKED_FROM = 0.1;
/** 57.4313 USDC for 500 XLM; at the 0.5% chosen unless told otherwise, at least this much. */
const MINIMUM = 571_441_435n;

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** The review of 500 XLM for USDC, with a preparation the test decides the state of. */
async function open({ state = 'ready' as 'ready' | 'preparing', impact = 0.001 as number | null } = {}) {
  const service = new MockWalletService({ speed: 0, setup: { signedIn: true, assets: { USDC: xlm(250) } } });
  const [from, to] = service.listedAssets();
  if (!from || !to) throw new Error('no assets');
  const quote = service.quoteSwap({ from: NATIVE, to: to.id, amountIn: xlm(500) });
  await vi.advanceTimersByTimeAsync(0);
  const answer = await quote;
  if (!answer.ok) throw new Error('no quote');
  const preparation = fakePreparation(state);
  const prepare = vi.spyOn(service, 'prepare').mockReturnValue(preparation.handle);
  vi.spyOn(service, 'getPriceImpact').mockResolvedValue(impact);
  let end!: (how: SwapConfirmation) => void;
  const confirmed = vi.spyOn(service, 'confirmSwap').mockImplementation(() => new Promise((resolve) => { end = resolve; }));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AppProviders service={service} scanner={new MockScanner(() => '')} timing={{ pollMs: POLL_MS }} locale="en">
      <MemoryRouter initialEntries={['/swap/review']}>
        <SwapFlowProvider>{children}</SwapFlowProvider>
      </MemoryRouter>
    </AppProviders>
  );
  const { result } = renderHook(
    () => ({ review: useSwapReview({ from, to, offer: answer.offer }, ASKED_FROM), result: useSwapFlow().result, path: useLocation().pathname }),
    { wrapper },
  );
  await advance(0);
  return {
    service,
    offer: answer.offer,
    preparation,
    prepare,
    confirmed,
    review: () => result.current.review,
    ended: () => ({ path: result.current.path, result: result.current.result }),
    end: (how: SwapConfirmation) => act(async () => end(how)),
  };
}

const lower = (amountOut: bigint) => (): Partial<SwapOffer> => ({ amountOut });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('what is signed', () => {
  it('is for the minimum on screen, by the path of the latest quote not under it', async () => {
    const { service, offer, review, confirmed, preparation, prepare } = await open();
    expect(review()).toMatchObject({ status: 'confirm', ready: true, order: { minOut: MINIMUM } });
    await advance(QUOTE_MS);
    // The same way: only prepared again.
    expect(preparation.handle.refresh).toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledTimes(1);
    changeQuotes(service, ({ path }) => ({ amountOut: MINIMUM, path: { ...path, route: { ...path.route, swapsChainXdr: 'another' } } }));
    await advance(QUOTE_MS);
    expect(review()).toMatchObject({ status: 'confirm', offer, order: { minOut: MINIMUM, path: { route: { swapsChainXdr: 'another' } } } });
    await advance(0);
    act(() => review().confirm());
    expect(confirmed).toHaveBeenCalledWith(review().order);
  });

  it('waits for the preparation and for the price impact', async () => {
    const { review, confirmed, preparation } = await open({ state: 'preparing' });
    expect(review()).toMatchObject({ status: 'confirm', ready: false });
    act(() => review().confirm());
    expect(confirmed).not.toHaveBeenCalled();
    act(() => preparation.set('ready'));
    expect(review().ready).toBe(true);
  });
});

describe('the quote', () => {
  it('is asked again every so often, the first time after as long: the review opens with a fresh one', async () => {
    const { service, preparation } = await open();
    const quotes = vi.spyOn(service, 'quoteSwap');
    await advance(QUOTE_MS - 1);
    expect(quotes).not.toHaveBeenCalled();
    await advance(1);
    expect(quotes).toHaveBeenCalledTimes(1);
    await advance(QUOTE_MS);
    expect(quotes).toHaveBeenCalledTimes(2);
    expect(preparation.handle.refresh).toHaveBeenCalledTimes(2);
  });

  it('is not asked while the passkey is, and at once when that was not given', async () => {
    const { service, review, end } = await open();
    const quotes = vi.spyOn(service, 'quoteSwap');
    act(() => review().confirm());
    await advance(10 * QUOTE_MS);
    expect(quotes).not.toHaveBeenCalled();
    await end({ ok: false, reason: 'cancelled' });
    expect(quotes).toHaveBeenCalledTimes(1);
  });

  it('is not asked once the two cannot be swapped', async () => {
    const { service, review, end } = await open();
    act(() => review().confirm());
    await end({ ok: false, reason: 'cannot-swap' });
    const quotes = vi.spyOn(service, 'quoteSwap');
    await advance(10 * QUOTE_MS);
    expect(quotes).not.toHaveBeenCalled();
  });
});

describe('a new price', () => {
  it('under the minimum is shown, and to be taken before anything is confirmed', async () => {
    const { service, review, preparation, prepare } = await open();
    changeQuotes(service, lower(MINIMUM - 1n));
    await advance(QUOTE_MS);
    await advance(0);
    // Prepared for the new minimum; the swap for the old one is not prepared again.
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(preparation.handle.refresh).not.toHaveBeenCalled();
    expect(review()).toMatchObject({ status: 'price-moved', offer: { amountOut: MINIMUM - 1n } });
    expect(review().order.minOut).toBeLessThan(MINIMUM);
    act(() => review().takeNewPrice());
    await advance(0);
    expect(review()).toMatchObject({ status: 'confirm', ready: true });
  });

  it('is held to another minimum once that is chosen', async () => {
    const { service, review } = await open();
    act(() => review().chooseMargin(10));
    expect(service.swapMargin()).toBe(10);
    expect(review().order.minOut).toBeGreaterThan(MINIMUM);
    // 0.3% lower: the minimum of before would have let it be.
    changeQuotes(service, lower(572_590_061n));
    await advance(QUOTE_MS);
    expect(review().status).toBe('price-moved');
  });

  it('is asked for at once when the network refuses the minimum, and taken whatever it is', async () => {
    const { service, review, preparation, offer } = await open();
    const quotes = vi.spyOn(service, 'quoteSwap');
    act(() => preparation.set('refused', { kind: 'price-moved' }));
    await advance(0);
    expect(quotes).toHaveBeenCalledTimes(1);
    expect(review()).toMatchObject({ status: 'price-moved', offer });
    preparation.handle.retry.mockImplementation(() => preparation.set('ready'));
    act(() => review().takeNewPrice());
    expect(review()).toMatchObject({ status: 'confirm', ready: true });
  });

  it('that cannot be had then ends it: the two cannot be swapped', async () => {
    const { service, review, preparation } = await open();
    vi.spyOn(service, 'quoteSwap').mockImplementation(async () => ({ ok: false, reason: 'cannot-swap' }));
    // By itself an answer like that changes nothing: its preparation finds out.
    await advance(QUOTE_MS);
    expect(review().status).toBe('confirm');
    act(() => preparation.set('refused', { kind: 'price-moved' }));
    await advance(0);
    expect(review().status).toBe('cannot-swap');
  });
});

describe('far below the market', () => {
  it('is agreed to once for as long as the review is open, and again when it is opened again', async () => {
    const { service, review, confirmed } = await open({ impact: ASKED_FROM });
    expect(review()).toMatchObject({ status: 'far-below-market', impact: ASKED_FROM, ready: false });
    act(() => review().confirm());
    expect(confirmed).not.toHaveBeenCalled();
    act(() => review().agree());
    expect(review()).toMatchObject({ status: 'confirm', ready: true });
    changeQuotes(service, lower(MINIMUM - 1n));
    await advance(QUOTE_MS);
    act(() => review().takeNewPrice());
    expect(review().status).toBe('confirm');
    expect((await open({ impact: ASKED_FROM })).review().status).toBe('far-below-market');
  });

  it('comes after a price that has moved, and is not asked when it cannot be told', async () => {
    const { service, review } = await open({ impact: ASKED_FROM });
    changeQuotes(service, lower(MINIMUM - 1n));
    await advance(QUOTE_MS);
    expect(review().status).toBe('price-moved');
    act(() => review().takeNewPrice());
    expect(review().status).toBe('far-below-market');
    expect((await open({ impact: null })).review()).toMatchObject({ status: 'confirm', ready: true, impact: null });
  });
});

describe('what the preparation finds', () => {
  it('that it cannot be swapped: said for good, and not prepared again', async () => {
    const { review, preparation, prepare } = await open();
    act(() => preparation.set('refused', { kind: 'cannot-swap' }));
    expect(review().status).toBe('cannot-swap');
    await advance(10 * QUOTE_MS);
    expect(review().status).toBe('cannot-swap');
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('that the swap before it went through: the wallet is told, and the review gives way', async () => {
    const { service, preparation, ended } = await open();
    const seen = vi.spyOn(service, 'earlierSwapSeen');
    act(() => preparation.set('refused', { kind: 'earlier-swap' }));
    await advance(0);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(ended()).toEqual({ path: '/swap/status', result: { kind: 'earlier-swap' } });
  });

  it('nothing while the passkey is asked for; once it is not given, what was found', async () => {
    const { service, review, preparation, end } = await open();
    const seen = vi.spyOn(service, 'earlierSwapSeen');
    act(() => review().confirm());
    for (const kind of ['price-moved', 'earlier-swap', 'cannot-swap'] as const) {
      act(() => preparation.set('refused', { kind }));
      await advance(QUOTE_MS);
      expect(review().status).toBe('waiting');
    }
    expect(seen).not.toHaveBeenCalled();
    await end({ ok: false, reason: 'cancelled' });
    expect(review().status).toBe('cannot-swap');
  });

  it.each([
    ['fee-short', null, 'fee-short'],
    ['unavailable', null, 'unavailable'],
    ['refused', null, 'not-prepared'],
    ['refused', { kind: 'shared-code-archived' }, 'not-prepared'],
  ] as const)('%s, with the problem %o: %s', async (state, problem, status) => {
    const { review, preparation } = await open();
    act(() => preparation.set(state, problem));
    expect(review()).toMatchObject({ status, problem, ready: false });
    preparation.handle.retry.mockImplementation(() => preparation.set('ready'));
    act(() => review().retry());
    expect(review().status).toBe('confirm');
  });
});

describe('how the passkey ends', () => {
  it.each(['price-moved', 'earlier-swap'] as const)('%s: the review gives way to say so', async (reason) => {
    const { review, end, ended } = await open();
    act(() => review().confirm());
    expect(review().status).toBe('waiting');
    await end({ ok: false, reason });
    expect(ended()).toEqual({ path: '/swap/status', result: { kind: reason } });
  });

  it('signed: the review gives way to following it', async () => {
    const { review, end, ended } = await open();
    act(() => review().confirm());
    const ticket = { kind: 'swap', venue: 'aquarius', hash: 'ab', authExpiresAtLedger: 1, from: { code: 'XLM' }, to: { code: 'USDC' }, amountIn: '1' } as const;
    await end({ ok: true, value: ticket });
    expect(ended()).toEqual({ path: '/swap/status', result: { kind: 'ticket', ticket } });
  });

  it.each([
    ['cancelled', 'confirm'],
    ['too-late', 'too-late'],
    ['network', 'unavailable'],
    ['cannot-swap', 'cannot-swap'],
  ] as const)('%s: stays on the review, as %s', async (reason, status) => {
    const { review, end, ended } = await open();
    act(() => review().confirm());
    await end({ ok: false, reason });
    expect(review().status).toBe(status);
    expect(ended()).toEqual({ path: '/swap/review', result: null });
    if (status === 'cannot-swap') return;
    if (status === 'unavailable') act(() => review().retry());
    // Confirmed again from there.
    act(() => review().confirm());
    expect(review().status).toBe('waiting');
  });
});
