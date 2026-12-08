/**
 * What the recovery tool needs, from the 24 words alone.
 *
 * `findWalletByRecoveryCode` looks the account up in the recovery index and
 * checks that it really has this recovery signer. Then any operation can be
 * signed by the recovery code and paid for in one of three ways:
 * 1. the wallet's own fee account, through the backup signer;
 * 2. a fresh fee account at the backup signer's own address;
 * 3. exported: the authorisation signed here, the envelope signed and
 *    submitted elsewhere (`externalFeePayer`, valid for about an hour).
 */
import {
  type Op,
  type Ed25519KeyPair,
  type MlDsaKeyPair,
  type RecoveryRule,
  type Signer,
  bytesToHex,
  deriveRecoveryKeys,
  encodeAccountAddress,
  equalBytes,
  mlDsaPublicKeyHash,
  recoveryCodeToSeed64,
  wipe,
} from '@manatee/core';
import { FeeBumpTransaction, TransactionBuilder, xdr } from '@stellar/stellar-sdk/base';
import { mergeOp, prepareClassic } from '../classic.ts';
import type { ChainConfig } from '../config.ts';
import { type AccountAuthorization, type ContractCall, type PreparedCall, batchCall, prepareContractCall } from '../invoke.ts';
import { readTransactionLimits, withinLimits } from '../limits.ts';
import { type ClassicAccount, type WalletAccount, isOverNetworkLimit, lookupRecoveryIndex, readClassicAccount, readWalletAccount, signsAlone } from '../read.ts';
import { recoveryCodeAccountSigner } from '../signers.ts';
import { type FeePayer, type TxRecord, externalFeePayer, softwareFeePayer } from '../tx.ts';
import { feeAccountStatus, transferCall } from './money.ts';

/** About one hour of 5-second ledgers: the validity of an exported authorisation. */
export const EXPORT_VALID_LEDGERS = 720;

export interface RecoveryCodeKeys {
  readonly signing: MlDsaKeyPair;
  readonly lookup: Ed25519KeyPair;
  readonly backup: Ed25519KeyPair;
}

export type RecoveryLookup =
  /** The index has no account for this code: ask for the address. */
  | { readonly state: 'not-registered'; readonly keys: RecoveryCodeKeys }
  /** The index names an address with no account. */
  | { readonly state: 'no-account'; readonly account: string; readonly keys: RecoveryCodeKeys }
  /** The account no longer has this recovery signer: the code was replaced. */
  | { readonly state: 'revoked'; readonly account: string; readonly wallet: WalletAccount; readonly keys: RecoveryCodeKeys }
  /** The signer is there, but in a rule the first tool does not handle (a threshold, for example). */
  | { readonly state: 'unsupported'; readonly account: string; readonly wallet: WalletAccount; readonly keys: RecoveryCodeKeys }
  | {
      readonly state: 'found';
      readonly account: string;
      readonly wallet: WalletAccount;
      readonly keys: RecoveryCodeKeys;
      readonly rule: RecoveryRule;
      /** The signer as stored on the account. */
      readonly signer: Signer;
      /** The wallet's fee account, from the rule. */
      readonly feeAccount: string;
      /** Whether some of the wallet's entries are archived (the next transaction restores them). */
      readonly archived: boolean;
    };

/** From 24 words: the account, and whether it really has this recovery signer. `account` skips the index. */
export async function findWalletByRecoveryCode(cfg: ChainConfig, words: string, account?: string): Promise<RecoveryLookup> {
  const seed64 = recoveryCodeToSeed64(words);
  let derived;
  try {
    derived = deriveRecoveryKeys(seed64);
  } finally {
    wipe(seed64);
  }
  const keys: RecoveryCodeKeys = { signing: derived.signing, lookup: derived.lookup, backup: derived.backupFeeSigner };
  try {
    return await lookUp(cfg, keys, account);
  } catch (e) {
    // Nothing comes back to forget them later.
    wipe(keys.signing.secretKey, keys.lookup.secretKey, keys.backup.secretKey);
    throw e;
  }
}

async function lookUp(cfg: ChainConfig, keys: RecoveryCodeKeys, account: string | undefined): Promise<RecoveryLookup> {
  const address = account ?? (await lookupRecoveryIndex(cfg, keys.lookup.publicKey));
  if (address === null) return { state: 'not-registered', keys };
  const wallet = await readWalletAccount(cfg, address);
  if (wallet.state === 'missing') return { state: 'no-account', account: address, keys };
  // An archived wallet is read in full; using it restores what is archived.
  const hash = mlDsaPublicKeyHash(keys.signing.publicKey);
  const rule = wallet.value.view.recoveryRules.find((r) => equalBytes(r.publicKeyHash, hash));
  if (rule === undefined) {
    const elsewhere = wallet.value.rules.some((r) =>
      r.signers.some((s) => s.type === 'External' && s.keyData.length >= 32 && equalBytes(s.keyData.subarray(0, 32), hash)),
    );
    return elsewhere
      ? { state: 'unsupported', account: address, wallet: wallet.value, keys }
      : { state: 'revoked', account: address, wallet: wallet.value, keys };
  }
  const signer = rule.rule.signers[0] as Signer;
  return {
    state: 'found',
    account: address,
    wallet: wallet.value,
    keys,
    rule,
    signer,
    feeAccount: encodeAccountAddress(rule.feeAccountPublicKey),
    archived: wallet.state === 'archived',
  };
}

/** The recovery code signing for the account through its rule. */
export function recoveryAuthorization(found: Extract<RecoveryLookup, { state: 'found' }>): AccountAuthorization {
  return { account: found.account, ruleId: found.rule.rule.id, sign: recoveryCodeAccountSigner(found.signer, found.keys.signing) };
}

export interface FeeSource {
  readonly payer: FeePayer;
  readonly account: ClassicAccount | null;
  /** Whether it can pay now: it exists, the backup key signs for it, and it holds at least `RECOVERY_MIN_SPENDABLE`. */
  readonly usable: boolean;
  /** Whether the backup key signs for it (with weight enough for any change), whatever it holds. */
  readonly signs: boolean;
}

/** What a fee source must hold, spendable, to be offered: enough for a few transactions, archived entries restored included. */
export const RECOVERY_MIN_SPENDABLE = 500_000n;

/** The first two ways to pay, with whether each works right now. */
export async function recoveryFeeSources(
  cfg: ChainConfig,
  found: Extract<RecoveryLookup, { state: 'found' }>,
): Promise<{ readonly walletFeeAccount: FeeSource; readonly ownAccount: FeeSource }> {
  const backup = found.keys.backup;
  const own = encodeAccountAddress(backup.publicKey);
  const [fee, mine] = await Promise.all([readClassicAccount(cfg, found.feeAccount), readClassicAccount(cfg, own)]);
  const feeLive = fee.state === 'live' ? fee.value : null;
  const mineLive = mine.state === 'live' ? mine.value : null;
  const backupSigns = feeLive !== null && signsAlone(feeLive, backup.publicKey);
  const mineSigns = mineLive !== null && signsAlone(mineLive, backup.publicKey);
  return {
    walletFeeAccount: {
      payer: softwareFeePayer(found.feeAccount, backup.secretKey),
      account: feeLive,
      signs: backupSigns,
      usable: backupSigns && feeLive !== null && feeLive.spendable >= RECOVERY_MIN_SPENDABLE,
    },
    ownAccount: {
      payer: softwareFeePayer(own, backup.secretKey),
      account: mineLive,
      signs: mineSigns,
      usable: mineSigns && mineLive !== null && mineLive.spendable >= RECOVERY_MIN_SPENDABLE,
    },
  };
}

/**
 * The third way: the call with its authorisation signed by the recovery
 * code, as an unsigned envelope from `source` (an existing classic account
 * that signs and submits elsewhere). Valid for about an hour by default.
 */
export function exportRecoveryCall(
  cfg: ChainConfig,
  params: {
    readonly found: Extract<RecoveryLookup, { state: 'found' }>;
    readonly source: string;
    readonly call: ContractCall;
    readonly validForLedgers?: number;
    readonly label?: string;
  },
): Promise<PreparedCall> {
  return prepareContractCall(cfg, {
    feePayer: externalFeePayer(params.source),
    call: params.call,
    authorization: recoveryAuthorization(params.found),
    validForLedgers: params.validForLedgers ?? EXPORT_VALID_LEDGERS,
    label: params.label ?? 'exported',
  });
}

/**
 * A record with the envelope signed elsewhere put in. The envelope must be
 * this transaction (same source, sequence number and operations), signed,
 * perhaps with another fee or inside a fee bump: the record then follows the
 * new hash, and still looks the old one up.
 */
export function withSignedEnvelope(record: TxRecord, signedEnvelope: string): TxRecord {
  const tx = TransactionBuilder.fromXDR(signedEnvelope, record.networkPassphrase);
  const inner = tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx;
  const env = inner.toEnvelope().toXdrObject() as unknown as { v1?: { tx: { operations: readonly unknown[] } } };
  const ops = (env.v1?.tx.operations ?? []).map((op) => xdr.Operation.fromXdrObject(op as Parameters<typeof xdr.Operation.fromXdrObject>[0]).toXDR('base64'));
  const same =
    inner.source === record.source &&
    inner.sequence === record.sequence &&
    ops.length === record.operations.length &&
    ops.every((op, i) => op === record.operations[i]);
  if (!same) throw new Error('the signed envelope is another transaction');
  if (tx.signatures.length === 0 && inner.signatures.length === 0) throw new Error('the envelope is not signed');
  const hash = bytesToHex(tx.hash());
  return {
    ...record,
    envelope: signedEnvelope,
    hash,
    ...(hash === record.hash ? {} : { supersedes: [...(record.supersedes ?? []), record.hash] }),
  };
}

/** Moves all of a token out of the wallet, signed by the recovery code: what recovery can always do. */
export function prepareRecoveryTransfer(
  cfg: ChainConfig,
  params: {
    readonly found: Extract<RecoveryLookup, { state: 'found' }>;
    readonly feePayer: FeePayer;
    readonly to: string;
    readonly amount: bigint;
    readonly token?: string;
    readonly validForLedgers?: number;
  },
): Promise<PreparedCall> {
  return prepareContractCall(cfg, {
    feePayer: params.feePayer,
    call: transferCall(params.token ?? cfg.nativeToken, params.found.account, params.to, params.amount),
    authorization: recoveryAuthorization(params.found),
    validForLedgers: params.validForLedgers ?? EXPORT_VALID_LEDGERS,
    label: 'recovery-transfer',
  });
}

export interface TokenTransfer {
  readonly token: string;
  readonly amount: bigint;
}

/** Not even one transfer fits in a transaction within the network's limits. */
export class TooLargeError extends Error {
  constructor() {
    super('the transfer does not fit in a transaction within the network\'s limits');
    this.name = 'TooLargeError';
  }
}

/**
 * Moves several tokens out of the wallet in one transaction, signed by the
 * recovery code: the first `count` transfers, as many as fit within the
 * network's limits (one transfer alone is a plain `transfer`; more are `Call`s
 * in one batch of the account). Whatever did not fit goes in a later
 * transaction: call again with the rest.
 */
export async function prepareRecoveryTransfers(
  cfg: ChainConfig,
  params: {
    readonly found: Extract<RecoveryLookup, { state: 'found' }>;
    readonly feePayer: FeePayer;
    readonly to: string;
    readonly transfers: readonly TokenTransfer[];
    readonly validForLedgers?: number;
  },
): Promise<{ readonly prepared: PreparedCall; readonly count: number }> {
  if (params.transfers.length === 0) throw new Error('nothing to move');
  const limits = await readTransactionLimits(cfg);
  const account = params.found.account;
  let count = params.transfers.length;
  for (;;) {
    const chunk = params.transfers.slice(0, count);
    let prepared: PreparedCall | null = null;
    try {
      prepared =
        count === 1
          ? await prepareRecoveryTransfer(cfg, { ...params, token: chunk[0]!.token, amount: chunk[0]!.amount })
          : await prepareContractCall(cfg, {
              feePayer: params.feePayer,
              call: batchCall(
                account,
                chunk.map((t): Op => ({ op: 'Call', ...transferCall(t.token, account, params.to, t.amount) })),
                params.found.rule.rule.id,
              ),
              authorization: recoveryAuthorization(params.found),
              validForLedgers: params.validForLedgers ?? EXPORT_VALID_LEDGERS,
              label: 'recovery-transfers',
            });
    } catch (e) {
      if (!isOverNetworkLimit(e) || count === 1) throw e;
    }
    if (prepared !== null && withinLimits(prepared.record, limits)) return { prepared, count };
    if (count === 1) throw new TooLargeError();
    count = Math.ceil(count / 2);
  }
}

/** The fee account cannot be merged as it is: it holds more than signers, or sponsors reserves. */
export class SweepBlockedError extends Error {
  constructor(reason: string) {
    super(`the fee account cannot be emptied: ${reason}`);
    this.name = 'SweepBlockedError';
  }
}

/**
 * Empties the fee account into an existing classic account by merging it
 * (everything arrives, reserves included, less the fee; its signers go with
 * it). The fee payer must be the fee account itself (paid through the backup
 * signer), which must be able to sign alone.
 */
export async function prepareSweepFeeAccount(
  cfg: ChainConfig,
  params: { readonly feePayer: FeePayer; readonly destination: string },
): Promise<TxRecord> {
  if (params.destination === params.feePayer.address) throw new SweepBlockedError('it cannot be merged into itself');
  const [fee, destination] = await Promise.all([readClassicAccount(cfg, params.feePayer.address), readClassicAccount(cfg, params.destination)]);
  if (fee.state !== 'live') throw new Error('the fee account does not exist');
  if (destination.state !== 'live') throw new SweepBlockedError('the destination account does not exist');
  const a = fee.value;
  if (a.numSubEntries !== a.signers.length + a.otherSignerCount) throw new SweepBlockedError('it holds trustlines, offers or data');
  if ((a.sponsoring ?? 0) > 0) throw new SweepBlockedError('it sponsors reserves of other accounts');
  if (!signsAlone(a, params.feePayer.signerPublicKey)) throw new SweepBlockedError('the key cannot sign it alone');
  return prepareClassic(cfg, { feePayer: params.feePayer, operations: [mergeOp(params.destination)], label: 'sweep-fee-account' });
}

/** The fee account's spendable XLM, as shown. */
export function spendableOf(account: ClassicAccount): bigint {
  return feeAccountStatus(account).spendable;
}
