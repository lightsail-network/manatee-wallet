/** What the package needs to know about a network. */
import { type KnownVerifiers, type WalletContracts, hexToBytes } from '@manatee/core';
import { Asset } from '@stellar/stellar-sdk/base';
import { RpcClient, type RpcOptions } from './rpc.ts';
import type { AquariusConfig } from './aquarius.ts';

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
  /** What the fee account keeps, moves and is topped up with. Defaults: `DEFAULT_FEE_RULES`. */
  readonly feeRules?: Partial<FeeAccountRules>;
  /** For swaps at Aquarius: `MAINNET_AQUARIUS` or `TESTNET_AQUARIUS`. A network without it has none there. */
  readonly aquarius?: AquariusConfig;
}

export interface FeeLimits {
  /** Any transaction's total fee (inclusion and resources); over the fee a person confirmed, if one did (`confirmedFeeLimit`). */
  readonly call: bigint;
  /** The wallet's creation: what the activation minimum leaves once the fee account keeps its share. */
  readonly creation: bigint;
  /** The inclusion part of any transaction, all operations together. */
  readonly inclusion: bigint;
}

const XLM = 10_000_000n;

/**
 * - `call`: 1 XLM. The hard limit of a transaction nobody looks at (moving
 *   the fee account's excess): ordinary ones cost a few hundredths of an XLM.
 *   One a person confirms may cost more, since rent sometimes does: they are
 *   shown its fee, and it may go over that by this much (`confirmedFeeLimit`).
 * - `creation`: 2 XLM. With the activation minimum (5 XLM) less the 1.5 XLM
 *   locked for the account and the backup signer, even a creation at this
 *   limit leaves 1.5 XLM spendable, above the 1 XLM reminder.
 * - `inclusion`: 0.1 XLM, the most the inclusion fee may rise to in congestion.
 */
export const DEFAULT_FEE_LIMITS: FeeLimits = { call: XLM, creation: 2n * XLM, inclusion: XLM / 10n };

export function feeLimits(cfg: ChainConfig): FeeLimits {
  return { ...DEFAULT_FEE_LIMITS, ...cfg.feeLimits };
}

/** The fee account's amounts, stroops. */
export interface FeeAccountRules {
  /** Spendable balance the fee account keeps above what is locked, and what a top-up restores, unless the person chose another (`KEEP_CHOICES`). */
  readonly keepSpendable: bigint;
  /** Excess smaller than this stays. */
  readonly moveThreshold: bigint;
  /** Below this spendable balance, top up. */
  readonly lowSpendable: bigint;
  /** Room a top-up leaves for its own fee. */
  readonly topUpFee: bigint;
  /** What must arrive before a wallet can be created. */
  readonly activationMinimum: bigint;
  /** What a fee source must hold, spendable, to be offered in recovery: enough for a few transactions, archived entries restored included. */
  readonly recoveryMinSpendable: bigint;
}

export const DEFAULT_FEE_RULES: FeeAccountRules = {
  keepSpendable: 2n * XLM,
  moveThreshold: XLM / 10n,
  lowSpendable: XLM,
  topUpFee: (2n * XLM) / 100n,
  activationMinimum: 5n * XLM,
  recoveryMinSpendable: XLM / 20n,
};

/** What a person can have the fee account keep spendable, stroops. Bounded: only a software key protects it. */
export const KEEP_CHOICES: readonly bigint[] = [2n * XLM, 5n * XLM, 10n * XLM, 20n * XLM];

export function feeRules(cfg: ChainConfig): FeeAccountRules {
  return { ...DEFAULT_FEE_RULES, ...cfg.feeRules };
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

/** The address of the native asset's (XLM's) token contract on a network. */
export function nativeTokenAddress(networkPassphrase: string): string {
  return Asset.native().contractId(networkPassphrase);
}
