/**
 * What transactions may cost.
 *
 * - The inclusion fee follows the network: the 90th percentile of recent
 *   inclusion fees (`getFeeStats`, asked at most every 15 seconds), at least
 *   `baseFee` (100 stroops), and all operations together at most
 *   `feeLimits.inclusion` (0.1 XLM).
 * - Every transaction's total fee has a limit, checked when it is signed: a
 *   simulation (that is, an RPC) cannot make the fee account pay more than
 *   that. It is `feeLimits`, on top of the fee a person was shown and
 *   confirmed, if one was (`confirmedFeeLimit`).
 */
import { type ChainConfig, feeLimits } from './config.ts';
import type { FeeStats, RpcClient } from './rpc.ts';

/** A transaction would cost more than its limit. Nothing was signed. */
export class FeeTooHighError extends Error {
  /** The fee it would cost, stroops. */
  readonly fee: bigint;
  /** The limit it went over, stroops. */
  readonly limit: bigint;
  constructor(fee: bigint, limit: bigint) {
    super(`the transaction would cost ${fee} stroops, more than the limit of ${limit}`);
    this.name = 'FeeTooHighError';
    this.fee = fee;
    this.limit = limit;
  }
}

/**
 * What a recorded call will cost, from its first simulation, restores
 * included: a quarter more for the verifiers the final simulation also runs,
 * and the network's inclusion fee. This is the fee to show.
 */
export async function expectedFee(cfg: ChainConfig, resourceFee: bigint): Promise<bigint> {
  return resourceFee + resourceFee / 4n + (await inclusionFee(cfg, { soroban: true, operations: 1 }));
}

/**
 * The most a transaction may cost that a person confirmed after they were
 * shown `shown`: `feeLimits.call` more. The fee is known for certain only once
 * the call is signed, and is a little higher; far more is an RPC, or a
 * network, not to be trusted with the fee account.
 */
export function confirmedFeeLimit(cfg: ChainConfig, shown: bigint): bigint {
  return shown + feeLimits(cfg).call;
}

/** The lowest inclusion fee per operation, stroops. */
export function minimumInclusionFee(cfg: ChainConfig): bigint {
  return BigInt(Math.max(100, cfg.baseFee ?? 100));
}

/** The highest inclusion fee per operation for a transaction of `operations` operations. */
export function maximumInclusionFee(cfg: ChainConfig, operations: number): bigint {
  const most = feeLimits(cfg).inclusion / BigInt(Math.max(1, operations));
  const least = minimumInclusionFee(cfg);
  return most > least ? most : least;
}

/** For how long an answer of `getFeeStats` is used, from when it was asked for, ms. */
const FEE_STATS_FOR = 15_000;

const recentStats = new WeakMap<RpcClient, { readonly askedAt: number; readonly stats: Promise<FeeStats> }>();

/** `getFeeStats`, or what the same client was last asked for, the request still under way included. One that failed is not kept. */
function feeStats(rpc: RpcClient, fresh: boolean): Promise<FeeStats> {
  const last = recentStats.get(rpc);
  if (!fresh && last !== undefined && Date.now() - last.askedAt < FEE_STATS_FOR) return last.stats;
  const asked = { askedAt: Date.now(), stats: rpc.getFeeStats() };
  recentStats.set(rpc, asked);
  asked.stats.catch(() => {
    if (recentStats.get(rpc) === asked) recentStats.delete(rpc);
  });
  return asked.stats;
}

/**
 * The inclusion fee per operation to offer now: recent fees' 90th percentile
 * for this kind of transaction, between the minimum and the maximum. When the
 * RPC cannot tell, the minimum (a refused transaction is rebuilt with more,
 * see `submitRecord`). The recent fees may be up to 15 seconds old, unless
 * `fresh`: for a transaction whose fee was refused as too low.
 */
export async function inclusionFee(
  cfg: ChainConfig,
  params: { readonly soroban: boolean; readonly operations: number; readonly fresh?: boolean },
): Promise<bigint> {
  const least = minimumInclusionFee(cfg);
  let recent = least;
  try {
    const stats = await feeStats(cfg.rpc, params.fresh ?? false);
    recent = BigInt((params.soroban ? stats.sorobanInclusionFee : stats.inclusionFee).p90);
  } catch {
    return least;
  }
  const most = maximumInclusionFee(cfg, params.operations);
  return recent < least ? least : recent > most ? most : recent;
}
