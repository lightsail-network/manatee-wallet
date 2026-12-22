/**
 * Finding a route to swap one token for another through the Aquarius AMM.
 *
 * Aquarius's path API only suggests a route: it is checked before it is
 * given, and the API's own amounts are not.
 */
import {
  type ScVal,
  base64Decode,
  decodeContractAddress,
  decodeScVal,
  expectAddress,
  expectBytes,
  expectVec,
  scAddressToStrKey,
} from '@manatee/core';
import type { ChainConfig } from './config.ts';
import { type FetchLike, NetworkError, postJson } from './rpc.ts';

// ------------------------------------------------------------------ configuration

export interface AquariusConfig {
  /** The Aquarius router. */
  readonly router: string;
  /** Base URL of the path API, without a slash at the end. */
  readonly pathApi: string;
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
