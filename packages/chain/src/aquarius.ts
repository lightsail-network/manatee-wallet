/**
 * Swapping one token for another through the Aquarius AMM, in one contract
 * call the smart account authorises.
 *
 *   find a route (Aquarius's path API) → check it → simulate the swap with no
 *   minimum: what it returns is the quote → record it again with the minimum
 *   the person accepts → the passkey → complete, submit, read what arrived.
 *
 * The path API only suggests a route. Its amounts are never used: the quote
 * is what the swap itself returns, and the minimum in the signed call is what
 * protects the person.
 *
 * A token on the route is a contract that can run any code, and could ask the
 * account for an authorisation of its own. What is signed is therefore never
 * what the simulation recorded, but compared with the tree built here from
 * the arguments: the swap, and inside it the one transfer of the token paid.
 *
 * With `collector` configured, the swap goes through a contract that takes a
 * fee from the output before it is handed over; amounts and minimums are then
 * what the account receives after that fee.
 */
import {
  type AuthorizedInvocation,
  type ScVal,
  base64Decode,
  decodeContractAddress,
  decodeScVal,
  expectAddress,
  expectBytes,
  expectType,
  expectVec,
  scAddressToStrKey,
  scvAddress,
  scvU32,
} from '@manatee/core';
import type { ChainConfig } from './config.ts';
import { type ContractCall, type SignedAuthorization, type UnsignedCall, invocationOf, recordContractCall } from './invoke.ts';
import { ContractCallError, type ReadResult, contractErrorCodeOf, readTokenBalance, simulateReadDetailed } from './read.ts';
import { type FetchLike, NetworkError, postJson } from './rpc.ts';
import { transferCall } from './wallet/money.ts';

// ------------------------------------------------------------------ configuration

/** A contract that swaps through the router and keeps a fee from the output. */
export interface AquariusCollector {
  readonly address: string;
  /** The fee is `ceil(output × feeFraction / denominator)`. The contract refuses more than its own maximum. */
  readonly feeFraction: number;
  /** The contract's own, fixed when it was deployed. */
  readonly denominator: number;
}

export interface AquariusConfig {
  /** The Aquarius router. */
  readonly router: string;
  /** Base URL of the path API, without a slash at the end. */
  readonly pathApi: string;
  /** Swaps go through this contract, for a fee. Without it, straight to the router, for none. */
  readonly collector?: AquariusCollector;
  /** Per request to the path API. Default 15 s. */
  readonly timeoutMs?: number;
  /** For the path API. Default `globalThis.fetch`. */
  readonly fetch?: FetchLike;
}

export const MAINNET_AQUARIUS: AquariusConfig = {
  router: 'CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK',
  pathApi: 'https://amm-api.aqua.network/api/external/v2',
};

export const TESTNET_AQUARIUS: AquariusConfig = {
  router: 'CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD',
  pathApi: 'https://amm-api-testnet.aqua.network/api/external/v2',
};

function aquariusConfig(cfg: ChainConfig): AquariusConfig {
  if (cfg.aquarius === undefined) throw new Error('this network has no Aquarius');
  return cfg.aquarius;
}

// ------------------------------------------------------------------ routes

/** A route checked to lead from one token to the other. */
export interface AquariusRoute {
  readonly tokenIn: string;
  readonly tokenOut: string;
  /** The pools it goes through, as the contract takes them (`swaps_chain`). */
  readonly swapsChain: ScVal;
  /** The same in base64 XDR, as it was read: what tells one route from another. */
  readonly swapsChainXdr: string;
}

/** The path API gave a route that cannot be read, or that is not one between the tokens asked for. */
export class AquariusRouteError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'AquariusRouteError';
  }
}

/** The most pools the router takes a swap through. */
const MAX_HOPS = 4;

const contractAddress = (v: ScVal, what: string): string => {
  const address = expectAddress(v, what);
  if (address.type !== 'contract') throw new AquariusRouteError(`${what} is not a contract`);
  return scAddressToStrKey(address);
};

/**
 * Reads a route from base64 `ScVal` XDR, a list of `(pool's tokens, pool
 * index, token out)`, and checks that it leads from `tokenIn` to `tokenOut`:
 * 1 to 4 pools, each holding the token that goes in and the one that comes
 * out. Throws `AquariusRouteError` otherwise.
 */
export function aquariusRouteFromXdr(chainXdr: string, params: { readonly tokenIn: string; readonly tokenOut: string }): AquariusRoute {
  const { tokenIn, tokenOut } = params;
  let swapsChain: ScVal;
  let hops: { readonly poolTokens: readonly string[]; readonly tokenOut: string }[];
  try {
    swapsChain = decodeScVal(base64Decode(chainXdr));
    hops = expectVec(swapsChain, 'route').map((v) => {
      const hop = expectVec(v, 'hop');
      const [tokens, index, out] = hop;
      if (hop.length !== 3 || tokens === undefined || index === undefined || out === undefined) throw new AquariusRouteError('a hop is not three values');
      expectBytes(index, 'pool index', 32);
      return {
        poolTokens: expectVec(tokens, 'pool tokens').map((t) => contractAddress(t, 'pool token')),
        tokenOut: contractAddress(out, 'token out'),
      };
    });
  } catch (e) {
    if (e instanceof AquariusRouteError) throw e;
    throw new AquariusRouteError(`the route cannot be read: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  if (tokenIn === tokenOut) throw new AquariusRouteError('a route from a token to itself');
  if (hops.length === 0 || hops.length > MAX_HOPS) throw new AquariusRouteError(`a route of ${hops.length} pools`);
  let from = tokenIn;
  for (const hop of hops) {
    if (hop.tokenOut === from) throw new AquariusRouteError('a hop gives back the token it takes');
    if (!hop.poolTokens.includes(from)) throw new AquariusRouteError(`a pool on the route does not hold ${from}`);
    if (!hop.poolTokens.includes(hop.tokenOut)) throw new AquariusRouteError(`a pool on the route does not hold ${hop.tokenOut}`);
    from = hop.tokenOut;
  }
  if (from !== tokenOut) throw new AquariusRouteError(`the route ends at ${from}, not ${tokenOut}`);
  return { tokenIn, tokenOut, swapsChain, swapsChainXdr: chainXdr };
}

/**
 * Asks the path API for the best route for `amountIn`. Null when there is
 * none now, or when Aquarius does not know one of the tokens. Throws
 * `NetworkError` when the API cannot be reached or does not answer sensibly,
 * `AquariusRouteError` when its route is not one to use, and the reason of
 * `signal` once that is aborted, the request with it.
 */
export async function findAquariusRoute(
  cfg: ChainConfig,
  params: { readonly tokenIn: string; readonly tokenOut: string; readonly amountIn: bigint; readonly signal?: AbortSignal },
): Promise<AquariusRoute | null> {
  const aquarius = aquariusConfig(cfg);
  const { tokenIn, tokenOut, amountIn, signal } = params;
  // Checked here, so that the API refusing an address can only mean it does not know the token.
  decodeContractAddress(tokenIn);
  decodeContractAddress(tokenOut);
  if (tokenIn === tokenOut) throw new Error('a swap needs two different tokens');
  if (amountIn <= 0n) throw new Error('a swap needs an amount above zero');
  const { status, text } = await postJson(
    `${aquarius.pathApi}/find-path/`,
    { token_in_address: tokenIn, token_out_address: tokenOut, amount: amountIn.toString() },
    { what: 'find-path', timeoutMs: aquarius.timeoutMs, fetch: aquarius.fetch, signal },
  );
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (e) {
    throw new NetworkError(status === 200 ? 'find-path: the answer is not JSON' : `find-path: HTTP ${status}`, { cause: e });
  }
  const answer = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  if (status === 400 && ('token_in_address' in answer || 'token_out_address' in answer)) return null;
  if (status !== 200) throw new NetworkError(`find-path: HTTP ${status}: ${text.slice(0, 200)}`);
  if (answer['success'] === false) return null;
  if (answer['success'] !== true) throw new NetworkError('find-path: unexpected answer');
  const chainXdr = answer['swap_chain_xdr'];
  if (typeof chainXdr !== 'string') throw new AquariusRouteError('the answer has no route');
  return aquariusRouteFromXdr(chainXdr, { tokenIn, tokenOut });
}

// ------------------------------------------------------------------ the call

export interface AquariusSwapCall {
  readonly call: ContractCall;
  /** What the account's authorisation must carry inside the call, exactly: the transfer of the token paid. */
  readonly expectedSubInvocations: readonly AuthorizedInvocation[];
}

const u128 = (value: bigint): ScVal => ({ type: 'u128', value });

/**
 * The contract call of a swap and the authorisation it needs: `swap_chained`
 * on the router, or on the collector when one is configured, which then is
 * also the one the token is paid to. `minOut`: the least the account accepts,
 * after the collector's fee.
 */
export function aquariusSwapCall(
  cfg: ChainConfig,
  params: { readonly account: string; readonly route: AquariusRoute; readonly amountIn: bigint; readonly minOut: bigint },
): AquariusSwapCall {
  const { router, collector } = aquariusConfig(cfg);
  const { account, route, amountIn, minOut } = params;
  if (amountIn <= 0n) throw new Error('a swap needs an amount above zero');
  if (collector !== undefined && !(Number.isInteger(collector.feeFraction) && collector.feeFraction >= 0 && collector.feeFraction < collector.denominator)) {
    throw new Error('the swap fee is not a fraction of the output');
  }
  const contract = collector?.address ?? router;
  return {
    call: {
      contract,
      fn: 'swap_chained',
      args: [
        scvAddress(account),
        route.swapsChain,
        scvAddress(route.tokenIn),
        u128(amountIn),
        u128(minOut),
        ...(collector === undefined ? [] : [scvU32(collector.feeFraction)]),
      ],
    },
    expectedSubInvocations: [invocationOf(transferCall(route.tokenIn, account, contract, amountIn))],
  };
}

// ------------------------------------------------------------------ quotes

export type AquariusQuote =
  | {
      readonly ok: true;
      readonly route: AquariusRoute;
      readonly amountIn: bigint;
      /** What the account would receive now, after the collector's fee if there is one. */
      readonly amountOut: bigint;
      /** The simulation's resource fee, stroops: an estimate. The final one is somewhat higher (it runs the verifiers too). Null when the RPC gave none. */
      readonly resourceFee: bigint | null;
    }
  | {
      readonly ok: false;
      /**
       * - `no-route`: Aquarius has no way between the two tokens for this amount;
       * - `insufficient-balance`: the account holds less than `amountIn`;
       * - `refused`: there is a route, but the swap fails on it now (a pool
       *   that cannot pay, for example), or would return nothing.
       */
      readonly reason: 'no-route' | 'insufficient-balance' | 'refused';
    };

/**
 * What a swap would give now: finds a route, then quotes on it
 * (`quoteAquariusRoute`). Network trouble is thrown (`NetworkError`,
 * `RpcError`), and so is a route not to be used (`AquariusRouteError`). Once
 * `signal` is aborted nothing more is asked, and its reason is thrown (an
 * `AbortError` by default), never network trouble.
 */
export async function quoteAquariusSwap(
  cfg: ChainConfig,
  params: { readonly account: string; readonly tokenIn: string; readonly tokenOut: string; readonly amountIn: bigint; readonly signal?: AbortSignal },
): Promise<AquariusQuote> {
  const route = await unlessAborted(params.signal, findAquariusRoute(cfg, params));
  return route === null ? { ok: false, reason: 'no-route' } : quoteAquariusRoute(cfg, { ...params, route });
}

/**
 * What a swap of `amountIn` would give now on a route already known, for this
 * amount or another: the swap itself simulated with no minimum, the path API
 * not asked. The simulation moves the account's tokens, so the account must
 * hold `amountIn`. No signer is asked. Never `no-route`. Network trouble and
 * `signal` as for `quoteAquariusSwap`.
 */
export async function quoteAquariusRoute(
  cfg: ChainConfig,
  params: { readonly account: string; readonly route: AquariusRoute; readonly amountIn: bigint; readonly signal?: AbortSignal },
): Promise<AquariusQuote> {
  const { account, route, amountIn, signal } = params;
  signal?.throwIfAborted();
  const { call } = aquariusSwapCall(cfg, { account, route, amountIn, minOut: 0n });
  let result: ReadResult;
  try {
    result = await unlessAborted(signal, simulateReadDetailed(cfg, call.contract, call.fn, call.args));
  } catch (e) {
    if (!(e instanceof ContractCallError)) throw e;
    // The code does not tell: a token reports a balance too low in its own way, and a pool that cannot pay may too.
    const short = await unlessAborted(signal, holdsLess(cfg, route.tokenIn, account, amountIn));
    return { ok: false, reason: short ? 'insufficient-balance' : 'refused' };
  }
  const amountOut = expectType(result.value, 'u128', 'swap result').value;
  if (amountOut === 0n) return { ok: false, reason: 'refused' };
  return { ok: true, route, amountIn, amountOut, resourceFee: result.resourceFee ?? null };
}

/** What `step` gives; when the signal was aborted meanwhile, its reason is thrown, however the step ended. */
async function unlessAborted<T>(signal: AbortSignal | undefined, step: Promise<T>): Promise<T> {
  try {
    return await step;
  } finally {
    signal?.throwIfAborted();
  }
}

async function holdsLess(cfg: ChainConfig, token: string, account: string, amount: bigint): Promise<boolean> {
  try {
    return (await readTokenBalance(cfg, token, account)) < amount;
  } catch (e) {
    if (e instanceof ContractCallError) return false;
    throw e;
  }
}

// ------------------------------------------------------------------ the real swap

/**
 * Records a swap for the passkey, as `recordContractCall` does: refused with
 * `AuthorizationMismatchError` unless the account is asked for exactly the
 * swap and its one transfer. `minOut` must be above zero, since it is what
 * protects the account. A price already past it is a `ContractCallError` for
 * which `aquariusPriceMoved` is true. Finish with `completeContractCall`.
 *
 * A swap that was signed and failed, or whose outcome is not known, can still
 * be applied until its authorisation expires: another swap in its place names
 * it in `replaces`, or both could go through.
 */
export async function recordAquariusSwap(
  cfg: ChainConfig,
  params: {
    /** The fee account. */
    readonly source: string;
    readonly account: string;
    readonly ruleId: number;
    readonly route: AquariusRoute;
    readonly amountIn: bigint;
    readonly minOut: bigint;
    /** Default 120 ledgers (about ten minutes). */
    readonly validForLedgers?: number;
    readonly maxFee?: bigint;
    /** The earlier swap's authorisation, as for `recordContractCall`: at most one of the two is ever applied. */
    readonly replaces?: Pick<SignedAuthorization, 'nonce' | 'expirationLedger'>;
  },
): Promise<UnsignedCall> {
  const { route, amountIn, minOut, ...options } = params;
  if (minOut <= 0n) throw new Error('a swap needs a minimum above zero');
  return recordContractCall(cfg, { ...options, ...aquariusSwapCall(cfg, { account: options.account, route, amountIn, minOut }) });
}

/** What a confirmed swap brought the account, from its outcome's `returnValue`; null when the RPC did not give it (the swap still happened). */
export function aquariusReceived(returnValue: ScVal | null): bigint | null {
  return returnValue?.type === 'u128' ? returnValue.value : null;
}

/** The router's `OutMinNotSatisfied`. The collector gives the same. */
const OUT_MIN_NOT_SATISFIED = 2006;

/**
 * Whether a swap failed because its price moved past the minimum: from the
 * `ContractCallError` of `recordAquariusSwap` or `completeContractCall`, or from a
 * `failed` outcome. False for any other failure, and for an outcome without
 * diagnostic events, which not every RPC gives.
 */
export function aquariusPriceMoved(failure: unknown): boolean {
  return contractErrorCodeOf(failure) === OUT_MIN_NOT_SATISFIED;
}
