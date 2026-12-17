/**
 * What the recovery tool needs, from the 24 words alone.
 *
 * `findWalletByRecoveryCode` looks the account up in the recovery index and
 * checks that it really has this recovery signer. Then any operation can be
 * signed by the recovery code and paid for in one of two ways:
 * 1. the wallet's own fee account, through the backup signer;
 * 2. a fresh fee account at the backup signer's own address.
 */
import {
  type Ed25519KeyPair,
  type MlDsaKeyPair,
  type RecoveryRule,
  type Signer,
  deriveRecoveryKeys,
  encodeAccountAddress,
  equalBytes,
  mlDsaPublicKeyHash,
  recoveryCodeToSeed64,
  wipe,
} from '@manatee/core';
import type { ChainConfig } from '../config.ts';
import { type AccountAuthorization, type PreparedCall, prepareContractCall } from '../invoke.ts';
import { type ClassicAccount, type WalletAccount, lookupRecoveryIndex, readClassicAccount, readWalletAccount, signsAlone } from '../read.ts';
import { recoveryCodeAccountSigner } from '../signers.ts';
import { type FeePayer, softwareFeePayer } from '../tx.ts';
import { transferCall } from './money.ts';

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

/** The two ways to pay, with whether each works right now. */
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
    ...(params.validForLedgers === undefined ? {} : { validForLedgers: params.validForLedgers }),
    label: 'recovery-transfer',
  });
}
