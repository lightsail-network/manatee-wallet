/** What any place to swap at needs: the least to accept, and how far a price is from that of a small swap. */
import { describe, expect, it } from 'vitest';
import { minimumReceived, priceImpact } from '../../src/index.ts';

const AMOUNT = 1_000_000_000n;

describe('minimumReceived', () => {
  it('takes the margin off and rounds down', () => {
    expect(minimumReceived(1_405_070_963n, 50)).toBe(1_398_045_608n);
    expect(minimumReceived(1_400_855_750n, 50)).toBe(1_393_851_471n);
    expect(minimumReceived(199n, 50)).toBe(198n);
    expect(minimumReceived(1n, 50)).toBe(0n);
    expect(minimumReceived(10n ** 30n, 0)).toBe(10n ** 30n);
    expect(minimumReceived(10n ** 30n, 10_000)).toBe(0n);
  });

  it('refuses a margin that is not one', () => {
    for (const bps of [-1, 0.5, 10_001, Number.NaN]) expect(() => minimumReceived(1n, bps)).toThrow(RangeError);
    expect(() => minimumReceived(-1n, 50)).toThrow(RangeError);
  });
});

describe('priceImpact', () => {
  const reference = { amountIn: 10_000_000n, amountOut: 14_100_000n };

  it('is how much worse the rate is than the reference', () => {
    // 1.405070963 against 1.41.
    expect(priceImpact({ amountIn: AMOUNT, amountOut: 1_405_070_963n }, reference)).toBe(0.003495770);
    expect(priceImpact({ amountIn: AMOUNT, amountOut: 705_000_000n }, reference)).toBe(0.5);
    expect(priceImpact({ amountIn: AMOUNT, amountOut: 0n }, reference)).toBe(1);
  });

  it('is 0 when the rate is the same or better', () => {
    expect(priceImpact({ amountIn: AMOUNT, amountOut: 1_410_000_000n }, reference)).toBe(0);
    expect(priceImpact({ amountIn: AMOUNT, amountOut: 1_500_000_000n }, reference)).toBe(0);
  });

  it('stays exact for amounts past what a number holds', () => {
    const big = 10n ** 30n;
    expect(priceImpact({ amountIn: big, amountOut: big - big / 1000n }, { amountIn: big, amountOut: big })).toBe(0.001);
  });

  it('refuses a reference that gave nothing', () => {
    expect(() => priceImpact({ amountIn: 1n, amountOut: 1n }, { amountIn: 1n, amountOut: 0n })).toThrow(RangeError);
    expect(() => priceImpact({ amountIn: 0n, amountOut: 1n }, reference)).toThrow(RangeError);
  });
});
