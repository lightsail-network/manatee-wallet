/** Classic operations on the fee account: signers, master weight, payments, merge. */
import { bytesToHex, decodeAccountAddress, encodeAccountAddress } from '@manatee/core';
import { Asset, Operation, type xdr } from '@stellar/stellar-sdk/base';
import type { ClassicAsset } from './assets.ts';
import type { ChainConfig } from './config.ts';
import { inclusionFee } from './fees.ts';
import { type FeePayer, type TxRecord, buildSignedRecord, nextSequence } from './tx.ts';

export interface SignerChange {
  /** Ed25519 public keys to remove. Removed first, so the account never needs room for both. */
  readonly remove?: readonly Uint8Array[];
  /** Ed25519 public keys to add with weight 1. */
  readonly add?: readonly Uint8Array[];
  /** New weight of the master key (0 disables it). */
  readonly masterWeight?: number;
}

/** The most signers a Stellar account may have besides its master key. */
export const MAX_ACCOUNT_SIGNERS = 20;

/**
 * The operations of a signer change. Given the account, its own key (the
 * master key, which the network refuses as a signer) is turned on and off
 * by the master weight instead: added means weight 1, removed weight 0.
 */
export function signerChangeOps(change: SignerChange, account?: string): xdr.Operation[] {
  const master = account === undefined ? null : bytesToHex(decodeAccountAddress(account));
  const isMaster = (pk: Uint8Array) => master !== null && bytesToHex(pk) === master;
  let masterWeight = change.masterWeight;
  if ((change.add ?? []).some(isMaster)) masterWeight = 1;
  if ((change.remove ?? []).some(isMaster)) masterWeight = 0;
  const ops: xdr.Operation[] = [];
  for (const pk of change.remove ?? []) {
    if (!isMaster(pk)) ops.push(Operation.setOptions({ signer: { ed25519PublicKey: encodeAccountAddress(pk), weight: 0 } }));
  }
  for (const pk of change.add ?? []) {
    if (!isMaster(pk)) ops.push(Operation.setOptions({ signer: { ed25519PublicKey: encodeAccountAddress(pk), weight: 1 } }));
  }
  if (masterWeight !== undefined) ops.push(Operation.setOptions({ masterWeight }));
  return ops;
}

/** A classic payment, in stroops of XLM or the given asset. */
export function paymentOp(destination: string, stroops: bigint, asset?: ClassicAsset): xdr.Operation {
  return Operation.payment({ destination, asset: asset ? new Asset(asset.code, asset.issuer) : Asset.native(), amount: stroopsToAmount(stroops) });
}

/** Creates `destination` with a starting balance in stroops (what an exchange does when it first pays a new address). */
export function createAccountOp(destination: string, stroops: bigint): xdr.Operation {
  return Operation.createAccount({ destination, startingBalance: stroopsToAmount(stroops) });
}

/** Adds (or, with limit 0, removes) the source account's trustline for a classic asset. Default limit: the most there is. */
export function changeTrustOp(asset: { readonly code: string; readonly issuer: string }, limitStroops?: bigint): xdr.Operation {
  return Operation.changeTrust({ asset: new Asset(asset.code, asset.issuer), ...(limitStroops === undefined ? {} : { limit: stroopsToAmount(limitStroops) }) });
}

/** Merges the source account into `destination` (a classic `G…` account), closing it. */
export function mergeOp(destination: string): xdr.Operation {
  return Operation.accountMerge({ destination });
}

/** Stroops as the SDK's 7-decimal amount string. */
export function stroopsToAmount(stroops: bigint): string {
  if (stroops < 0n) throw new RangeError('negative amount');
  const whole = stroops / 10_000_000n;
  const frac = (stroops % 10_000_000n).toString().padStart(7, '0');
  return `${whole}.${frac}`;
}

/** Builds and signs a classic transaction of the fee account. Store the record, then submit it. */
export async function prepareClassic(
  cfg: ChainConfig,
  params: {
    readonly feePayer: FeePayer;
    readonly operations: readonly xdr.Operation[];
    readonly label: string;
    readonly memo?: string;
    /** Absolute upper bound, e.g. before a relay transfer may be swept back. */
    readonly maxLedger?: number;
    /** Default 60 ledgers (about five minutes). */
    readonly validForLedgers?: number;
    /** The most it may cost, stroops. Default `feeLimits(cfg).call`. */
    readonly maxFee?: bigint;
  },
): Promise<TxRecord> {
  if (params.operations.length === 0) throw new Error('no operations');
  const [sequence, latest, fee] = await Promise.all([
    nextSequence(cfg, params.feePayer.address),
    cfg.rpc.getLatestLedger(),
    inclusionFee(cfg, { soroban: false, operations: params.operations.length }),
  ]);
  return buildSignedRecord(
    cfg,
    {
      source: params.feePayer.address,
      sequence,
      inclusionFee: fee,
      operations: params.operations,
      ...(params.memo ? { memo: params.memo } : {}),
      maxLedger: params.maxLedger ?? latest.sequence + (params.validForLedgers ?? 60),
      firstLedger: latest.sequence,
      ...(params.maxFee === undefined ? {} : { maxFee: params.maxFee }),
      label: params.label,
    },
    params.feePayer,
  );
}
