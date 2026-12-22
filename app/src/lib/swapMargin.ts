// How far under its quote a swap may land, in basis points (hundredths of a
// percent). The person chooses one of these on the review.

export const SWAP_MARGINS = [10, 50, 100] as const;
export type SwapMargin = (typeof SWAP_MARGINS)[number];

/** Until the person chooses. */
export const DEFAULT_SWAP_MARGIN: SwapMargin = 50;

export function isSwapMargin(value: unknown): value is SwapMargin {
  return (SWAP_MARGINS as readonly unknown[]).includes(value);
}
