// The places a swap can go through, by the name each goes by: a proper noun,
// the same in every language.

import type { SwapVenue } from '../wallet/types';

export const SWAP_VENUES: Record<SwapVenue, string> = {
  aquarius: 'Aquarius',
};

export function isSwapVenue(value: unknown): value is SwapVenue {
  return typeof value === 'string' && Object.hasOwn(SWAP_VENUES, value);
}
