// Prices for the mock wallet's swaps: each asset's in US dollars, as quoted
// on 2026-12-21, so amounts look right. Fixed, so every state can be shown again.

import type { Stroops } from '../../lib/amount';

const DOLLARS: Readonly<Record<string, number>> = {
  XLM: 0.1148626,
  USDC: 1,
  EURC: 1.0707,
  PYUSD: 0.9978,
  AQUA: 0.00018827,
  yXLM: 0.11486,
  yUSDC: 0.9981,
  BTC: 46486,
  ETH: 1443,
  XRP: 0.7776,
  BLND: 0.0068959,
  XRF: 0.0694,
  USDGLO: 0.9996,
  USDY: 1.1509,
  CETES: 0.0601,
  USTRY: 1.0824,
  AUDD: 0.6722,
};

/** Pools with little in them: a swap of this many dollars gets half the price. */
const DEPTH: Readonly<Record<string, number>> = { BLND: 5540, XRF: 7420, AUDD: 2030 };

/** What `amountIn` of one asset brings of another, by code; null when no pool has one of them (ARST, NGNC). */
export function mockAmountOut(from: string, to: string, amountIn: Stroops): Stroops | null {
  const [a, b] = [DOLLARS[from], DOLLARS[to]];
  if (a === undefined || b === undefined) return null;
  const dollars = Number(amountIn) * a;
  const depth = Math.min(DEPTH[from] ?? Infinity, DEPTH[to] ?? Infinity) * 1e7;
  // A little over, so that a round result is not cut one short by floating point.
  return BigInt(Math.floor(dollars / b / (1 + dollars / depth) + 1e-4));
}

/** `parts` in ten thousand of an amount: the mock's prices move by it. */
export function partOf(amount: Stroops, parts: bigint): Stroops {
  return (amount * parts) / 10_000n;
}
