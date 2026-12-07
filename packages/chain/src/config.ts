/** What the package needs to know about a network. */
import { type KnownVerifiers, PASSKEY_ALGORITHMS_OFFERED, type WalletContracts, hexToBytes } from '@manatee/core';
import { Asset } from '@stellar/stellar-sdk/base';
import { RpcClient, type RpcOptions } from './rpc.ts';

export interface ChainConfig {
  readonly rpc: RpcClient;
  readonly networkPassphrase: string;
  /** The native asset's token contract (XLM). */
  readonly nativeToken: string;
  readonly contracts: {
    readonly deployer: string;
    readonly recoveryIndex: string;
    readonly mlDsaVerifier: string;
    readonly p256Verifier: string;
    /** For ML-DSA passkeys (RFC 9964): their verifier and the key registry. A network without both offers P-256 only. */
    readonly mlDsaPasskeyVerifier?: string;
    readonly keyRegistry?: string;
  };
  /** Hash of the account code this wallet deploys. */
  readonly accountWasmHash: Uint8Array;
  /** Hashes of account code the wallet recognises; others get the "unknown code" warning. */
  readonly knownAccountWasmHashes: readonly Uint8Array[];
  /** The lowest inclusion fee per operation, in stroops. Default 100; above it, the network's recent fees decide (`inclusionFee`). */
  readonly baseFee?: number;
  /** The most a transaction may cost, by kind, in stroops. Defaults: `DEFAULT_FEE_LIMITS`. */
  readonly feeLimits?: Partial<FeeLimits>;
}

export interface FeeLimits {
  /** Any transaction's total fee (inclusion and resources). */
  readonly call: bigint;
  /** The wallet's creation: what the 5 XLM leave once the fee account keeps its share. */
  readonly creation: bigint;
  /** The inclusion part of any transaction, all operations together. */
  readonly inclusion: bigint;
}

const XLM = 10_000_000n;

/**
 * - `call`: 1 XLM. Ordinary calls cost a few hundredths of an XLM, restoring
 *   a wallet's own archived entries a few more; anything near 1 XLM is a
 *   network (or an RPC) that should not be trusted with the fee account.
 * - `creation`: 2 XLM, the activation minimum (5 XLM) less what the fee
 *   account keeps after creation (1.5 XLM locked for itself and the backup
 *   signer, plus 1.5 XLM spendable).
 * - `inclusion`: 0.1 XLM, the most the inclusion fee may rise to in congestion.
 */
export const DEFAULT_FEE_LIMITS: FeeLimits = { call: XLM, creation: 2n * XLM, inclusion: XLM / 10n };

export function feeLimits(cfg: ChainConfig): FeeLimits {
  return { ...DEFAULT_FEE_LIMITS, ...cfg.feeLimits };
}

/** The shape of `app/local-network.json` written by `contracts/scripts/local-network.sh`. */
export interface NetworkFile {
  readonly rpcUrl: string;
  readonly networkPassphrase: string;
  readonly friendbotUrl?: string;
  readonly nativeToken: string;
  readonly contracts: {
    readonly deployer: string;
    readonly recoveryIndex: string;
    readonly mlDsaVerifier: string;
    readonly p256Verifier: string;
    readonly mlDsaPasskeyVerifier?: string;
    readonly keyRegistry?: string;
    readonly accountWasmHash: string;
  };
}

export function configFromNetworkFile(file: NetworkFile, rpc?: Partial<RpcOptions>): ChainConfig {
  const hash = hexToBytes(file.contracts.accountWasmHash);
  return {
    rpc: new RpcClient({ url: file.rpcUrl, ...rpc }),
    networkPassphrase: file.networkPassphrase,
    nativeToken: file.nativeToken,
    contracts: {
      deployer: file.contracts.deployer,
      recoveryIndex: file.contracts.recoveryIndex,
      mlDsaVerifier: file.contracts.mlDsaVerifier,
      p256Verifier: file.contracts.p256Verifier,
      ...(file.contracts.mlDsaPasskeyVerifier ? { mlDsaPasskeyVerifier: file.contracts.mlDsaPasskeyVerifier } : {}),
      ...(file.contracts.keyRegistry ? { keyRegistry: file.contracts.keyRegistry } : {}),
    },
    accountWasmHash: hash,
    knownAccountWasmHashes: [hash],
  };
}

export function walletContracts(cfg: ChainConfig): WalletContracts {
  return {
    p256Verifier: cfg.contracts.p256Verifier,
    mlDsaVerifier: cfg.contracts.mlDsaVerifier,
    recoveryIndex: cfg.contracts.recoveryIndex,
    ...(cfg.contracts.mlDsaPasskeyVerifier ? { mlDsaPasskeyVerifier: cfg.contracts.mlDsaPasskeyVerifier } : {}),
    ...(cfg.contracts.keyRegistry ? { keyRegistry: cfg.contracts.keyRegistry } : {}),
  };
}

export function knownVerifiers(cfg: ChainConfig): KnownVerifiers {
  return {
    p256: cfg.contracts.p256Verifier,
    mlDsa: cfg.contracts.mlDsaVerifier,
    ...(cfg.contracts.mlDsaPasskeyVerifier ? { mlDsaPasskey: cfg.contracts.mlDsaPasskeyVerifier } : {}),
  };
}

/** Whether the network has both contracts ML-DSA passkeys need: the ML-DSA passkey verifier and the key registry. */
export function supportsMlDsaPasskeys(cfg: ChainConfig): boolean {
  return Boolean(cfg.contracts.mlDsaPasskeyVerifier) && Boolean(cfg.contracts.keyRegistry);
}

/**
 * The COSE algorithms to offer in `pubKeyCredParams`, in this order:
 * [-50, -49, -48, -7] where the network has both ML-DSA passkey contracts,
 * [-7] otherwise. Refuse a new passkey of an algorithm not in this list.
 */
export function offeredPasskeyAlgorithms(cfg: ChainConfig): readonly number[] {
  return supportsMlDsaPasskeys(cfg) ? PASSKEY_ALGORITHMS_OFFERED.withMlDsa : PASSKEY_ALGORITHMS_OFFERED.p256Only;
}

/** The address of the native asset's (XLM's) token contract on a network. */
export function nativeTokenAddress(networkPassphrase: string): string {
  return Asset.native().contractId(networkPassphrase);
}
