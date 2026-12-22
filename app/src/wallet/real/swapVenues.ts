// What differs between the venues a swap can go through, and choosing among
// them. Every switch here and in RealWalletService is over all of them: one
// added to SwapPath does not compile until each says what to do with it.

import {
  type AquariusQuote,
  AquariusRouteError,
  AuthorizationMismatchError,
  type ChainConfig,
  ContractCallError,
  ForeignAuthorizationError,
  type Outcome,
  type UnsignedCall,
  aquariusPriceMoved,
  aquariusReceived,
  quoteAquariusRoute,
  quoteAquariusSwap,
  recordAquariusSwap,
} from '@manatee/chain';
import type { Stroops } from '../../lib/amount';
import type { SwapPath, SwapProblem, SwapVenue } from '../types';
import { PreparationRefused } from './preparations';
import type { SwapNonce } from './storage/SignedSwaps';

/** What one venue would give now, before the margin the person accepts. */
export type VenueQuote =
  | {
      ok: true;
      path: SwapPath;
      amountIn: Stroops;
      amountOut: Stroops;
      /** Of its contract call, from the simulation. Null when the network did not say. */
      resourceFee: Stroops | null;
    }
  | { ok: false; reason: 'cannot-swap' | 'over-balance' };

/** Tokens are contracts here. Network trouble is thrown, as @manatee/chain throws it, and so is the reason of an aborted `signal`. */
export async function quoteAt(
  cfg: ChainConfig,
  venue: SwapVenue,
  params: { account: string; tokenIn: string; tokenOut: string; amountIn: Stroops; signal?: AbortSignal },
): Promise<VenueQuote> {
  switch (venue) {
    case 'aquarius':
      try {
        return fromAquarius(await quoteAquariusSwap(cfg, params));
      } catch (error) {
        if (error instanceof AquariusRouteError) return { ok: false, reason: 'cannot-swap' };
        throw error;
      }
  }
}

/** The same by a path already known, for this amount or another: the venue is not asked for one. */
export async function quoteBy(cfg: ChainConfig, path: SwapPath, params: { account: string; amountIn: Stroops }): Promise<VenueQuote> {
  switch (path.venue) {
    case 'aquarius':
      return fromAquarius(await quoteAquariusRoute(cfg, { ...params, route: path.route }));
  }
}

function fromAquarius(quote: AquariusQuote): VenueQuote {
  if (!quote.ok) return { ok: false, reason: quote.reason === 'insufficient-balance' ? 'over-balance' : 'cannot-swap' };
  const { route, amountIn, amountOut, resourceFee } = quote;
  return { ok: true, path: { venue: 'aquarius', route }, amountIn, amountOut, resourceFee };
}

/** The rule for choosing: whichever brings the most. With no offer, a balance too low is said before anything else. */
export function bestQuote(quotes: readonly VenueQuote[]): VenueQuote {
  const [first, ...others] = quotes.filter((quote) => quote.ok);
  if (first) return others.reduce((best, quote) => (quote.amountOut > best.amountOut ? quote : best), first);
  return quotes.find((quote) => !quote.ok && quote.reason === 'over-balance') ?? { ok: false, reason: 'cannot-swap' };
}

/**
 * Records a swap by the path it was quoted on: the call its one confirmation
 * signs. Refused with why (PreparationRefused) when it cannot be signed as it
 * stands. `tokenIn` and `tokenOut`: what the person was shown, whatever the
 * path says.
 */
export async function recordAt(
  cfg: ChainConfig,
  path: SwapPath,
  { tokenIn, tokenOut, ...params }: {
    /** The fee account. */
    source: string;
    account: string;
    ruleId: number;
    tokenIn: string;
    tokenOut: string;
    amountIn: Stroops;
    minOut: Stroops;
    validForLedgers: number;
    /** The swap in whose place it is. */
    replaces?: SwapNonce;
  },
): Promise<UnsignedCall> {
  switch (path.venue) {
    case 'aquarius': {
      const { route } = path;
      if (route.tokenIn !== tokenIn || route.tokenOut !== tokenOut) throw new Error('the route is for other assets');
      try {
        return await recordAquariusSwap(cfg, { ...params, route });
      } catch (error) {
        const problem = swapProblem(path.venue, error);
        throw problem === null ? error : new PreparationRefused({ kind: problem }, { cause: error });
      }
    }
  }
}

/** Whether a swap failed because its price went past the minimum: from the error it met, or a failed outcome. */
export function priceMovedAt(venue: SwapVenue, failure: unknown): boolean {
  switch (venue) {
    case 'aquarius':
      return aquariusPriceMoved(failure);
  }
}

/** Why a swap cannot be signed or sent as it stands, from the error it met; null for anything else, network trouble included. */
export function swapProblem(venue: SwapVenue, error: unknown): Extract<SwapProblem, 'price-moved' | 'cannot-swap'> | null {
  if (priceMovedAt(venue, error)) return 'price-moved';
  return error instanceof ContractCallError || error instanceof AuthorizationMismatchError || error instanceof ForeignAuthorizationError ? 'cannot-swap' : null;
}

/** What a confirmed swap brought; null when the network did not say. */
export function receivedAt(venue: SwapVenue, outcome: Extract<Outcome, { status: 'confirmed' }>): Stroops | null {
  switch (venue) {
    case 'aquarius':
      return aquariusReceived(outcome.returnValue);
  }
}
