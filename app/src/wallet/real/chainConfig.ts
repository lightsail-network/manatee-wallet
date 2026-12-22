// From the app's network configuration to @manatee/chain's, and chain's
// network errors to the one error screens know.

import { type ChainConfig, NetworkError, RpcClient, RpcError, nativeTokenAddress } from '@manatee/chain';
import { hexToBytes } from '@manatee/core';
import type { NetworkConfig, SwapVenueConfig } from '../../config/networks';
import { NetworkUnavailable } from '../errors';

/** How long one RPC call may take. */
const RPC_TIMEOUT_MS = 20_000;

/** Chain's configuration, or null on a network where the wallet's contracts are not deployed yet. */
export function chainConfigFor(network: NetworkConfig, rpcUrl: string): ChainConfig | null {
  const c = network.contracts;
  if (!c.deployer || !c.recoveryIndex || !c.mlDsaVerifier || !c.p256Verifier || !c.accountWasmHash) return null;
  return {
    rpc: new RpcClient({ url: rpcUrl, timeoutMs: RPC_TIMEOUT_MS }),
    networkPassphrase: network.networkPassphrase,
    nativeToken: c.nativeToken ?? nativeTokenAddress(network.networkPassphrase),
    contracts: {
      deployer: c.deployer,
      recoveryIndex: c.recoveryIndex,
      mlDsaVerifier: c.mlDsaVerifier,
      p256Verifier: c.p256Verifier,
      // ML-DSA passkeys, where the network has both of their contracts.
      ...(c.mlDsaPasskeyVerifier ? { mlDsaPasskeyVerifier: c.mlDsaPasskeyVerifier } : {}),
      ...(c.keyRegistry ? { keyRegistry: c.keyRegistry } : {}),
    },
    accountWasmHash: hexToBytes(c.accountWasmHash),
    knownAccountWasmHashes: (c.knownAccountWasmHashes.length ? c.knownAccountWasmHashes : [c.accountWasmHash]).map(hexToBytes),
    feeLimits: network.feeLimits,
    feeRules: network.feeRules,
    ...network.swapVenues.map(venuePart).reduce((all, part) => ({ ...all, ...part }), {}),
  };
}

/** The part of chain's configuration a swap venue has. */
function venuePart(venue: SwapVenueConfig): Pick<ChainConfig, 'aquarius'> {
  switch (venue.venue) {
    case 'aquarius':
      return { aquarius: venue.config };
  }
}

/** A failure to reach the network or a server error, as screens see it. */
export function isNetworkFailure(error: unknown): boolean {
  return error instanceof NetworkError || error instanceof RpcError || error instanceof NetworkUnavailable;
}

/** Runs a read; a network failure becomes NetworkUnavailable. */
export async function reading<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isNetworkFailure(error)) throw new NetworkUnavailable();
    throw error;
  }
}
