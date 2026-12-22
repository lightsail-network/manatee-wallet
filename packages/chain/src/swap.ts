/**
 * What any place to swap at needs: the least to accept for a quote, and how
 * far its price is from that of a small swap. The places themselves are in
 * modules of their own (aquarius.ts).
 */

/** The least to accept for a quote: `amountOut` less `marginBps` hundredths of a percent, rounded down. */
export function minimumReceived(amountOut: bigint, marginBps: number): bigint {
  if (!Number.isInteger(marginBps) || marginBps < 0 || marginBps > 10_000) throw new RangeError('the margin is not between 0 and 10000 basis points');
  if (amountOut < 0n) throw new RangeError('a negative amount');
  return (amountOut * BigInt(10_000 - marginBps)) / 10_000n;
}

/** What goes in and what comes out: a quote that is `ok`, from wherever it is. */
export interface SwapAmounts {
  readonly amountIn: bigint;
  readonly amountOut: bigint;
}

/** `priceImpact` is exact to this many parts. */
const IMPACT_PARTS = 1_000_000_000n;

/**
 * How much worse the rate of a swap is than that of a small one between the
 * same tokens, as a fraction (0.012 is 1.2%), rounded down to nine decimals;
 * 0 when it is not worse. A reference so small that its output has few digits
 * makes the result as coarse.
 */
export function priceImpact(full: SwapAmounts, reference: SwapAmounts): number {
  if (full.amountIn <= 0n || reference.amountIn <= 0n || reference.amountOut <= 0n || full.amountOut < 0n) {
    throw new RangeError('a price needs amounts above zero');
  }
  // full rate / reference rate, over one denominator.
  const got = full.amountOut * reference.amountIn;
  const expected = reference.amountOut * full.amountIn;
  if (got >= expected) return 0;
  return Number(((expected - got) * IMPACT_PARTS) / expected) / Number(IMPACT_PARTS);
}
