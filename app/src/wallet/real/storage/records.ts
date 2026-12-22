// What the wallet keeps on this device, so a creation or a transaction cut
// off half way can go on after a reload. Public data only: addresses,
// public keys, credential IDs, and transactions and authorisations already
// signed, which go on chain anyway. Never a PRF output, a fee key, a seed or
// recovery code words; the type check at the end and storage.test.ts enforce
// that on these types.
//
// Each record is written before the action it protects: the creation plan
// before the fee address is shown, a transaction's record before it is
// submitted, an operation's remaining steps before the first one runs.
//
// Bytes are strings: Hex for keys, Base64Url for credential IDs, Base64 for
// XDR (as RPC uses it). Plans and transactions are @manatee/chain's own
// records, which are plain JSON and hold no secret.

import type { PasskeyAlgorithm } from '@manatee/core';
import type { CreationPlan, TxRecord } from '@manatee/chain';
import type { NetworkId } from '../../../config/networks';
import type { SwapMargin } from '../../../lib/swapMargin';
import type { AssertNone, SecretFieldNames } from './secretFree';
import type { AddStep, ProtectionChange, RemoveStep, ReplaceStep, RpcChoice, SetupStep, SubmissionTicket } from '../../types';

export type Hex = string;
export type Base64Url = string;
export type Base64 = string;

export type { CreationPlan, TxRecord };

/** The wallet and passkey used last on this device. */
export interface LastAccount {
  walletAddress: string;
  credentialId: Base64Url;
  usedAt: number;
}

/** A wallet being created on this device, kept from signing its creation request until it is set up. */
export interface UnfinishedCreation {
  /** awaiting-funds: signed, waiting for XLM and the deploy; deployed: checked and set up from here. */
  stage: 'awaiting-funds' | 'deployed';
  /** The signed creation request and the passkey's pre-signed check (older plans also held a recovery check: dropped when read). */
  plan: CreationPlan;
  passkey: {
    credentialId: Base64Url;
    /** The key's bytes: uncompressed P-256 (65 bytes), or the raw ML-DSA key. */
    publicKey: Hex;
    /** The key's algorithm; records from before ML-DSA passkeys have none and are P-256. */
    algorithm?: PasskeyAlgorithm;
    name: string;
  };
  /** The transaction of the setup step under way, stored before it is submitted. */
  pending: TxRecord | null;
  setupDone: SetupStep[];
  startedAt: number;
}

/** A send, swap, top-up or account change, kept from before it is submitted until it lands or expires. */
export interface StoredSubmission {
  /** The wallet it belongs to: only that wallet's session sees it. Missing in records from before; those are left alone. */
  walletAddress?: string;
  ticket: SubmissionTicket;
  /** Present only once record is the signed classic payment, never a new payment on retry. */
  relayFee?: string;
  /** Classic fee for adding the asset before the first transfer. */
  addFee?: string;
  /** The signed transaction: resubmitted as it is, never signed again. Replaced when chain rebuilds it on a taken sequence number. */
  record: TxRecord;
  submittedAt: number;
}

/**
 * The authorisation of the last swap a wallet's passkey signed. It can be used
 * until its ledger, by anyone, whatever became of that swap: the next swap
 * takes over its nonce, so that at most one of the two is ever applied.
 */
export interface SignedSwap {
  walletAddress: string;
  /** A 63-bit number, decimal. */
  nonce: string;
  expirationLedger: number;
}

/** One step's signed transaction, kept until the step is confirmed. */
export interface StoredStep<S extends string> {
  step: S;
  record: TxRecord;
}

/** A new passkey's public parts, as the account and the fee account need them. */
export interface NewPasskeyPublic {
  credentialId: Base64Url;
  /** The key's bytes: 65 for P-256, the raw ML-DSA key otherwise. */
  publicKey: Hex;
  /** The key's algorithm; records from before ML-DSA passkeys have none and are P-256. */
  algorithm?: PasskeyAlgorithm;
  feePublicKey: Hex;
}

/**
 * An account change that did not finish; one per kind of UnfinishedOperation.
 * `pending` holds the steps already signed; a fee account step is prepared
 * when it runs, from the account's rules.
 */
export type StoredOperation = (
  | {
      kind: 'add-passkey';
      id: string;
      name: string;
      passkey: NewPasskeyPublic;
      /** A P-256 passkey added with protection on: the SHA-256 of its hardening key, hex (32 bytes). Never a secret. */
      hardeningKeyHash?: string;
      /** The same in operations stored before the hash was kept: the hardening public key itself, hex (2592 bytes). Still added hardened. */
      hardeningPublicKey?: string;
      doneSteps: AddStep[];
      pending: StoredStep<AddStep>[];
      startedAt: number;
    }
  | { kind: 'remove-passkey'; id: string; name: string; credentialId: Base64Url; doneSteps: RemoveStep[]; pending: StoredStep<RemoveStep>[]; startedAt: number }
  | {
      kind: 'replace-recovery-code';
      id: string;
      /** The old code's backup signer, hex; step 1 takes it off the fee account. Missing in operations stored before that step existed. */
      oldBackupSigner?: string;
      /** The new code's public keys, hex (ML-DSA-87 and backup signer): its rule is checked against them. Never a secret. */
      newRecovery?: { publicKey: string; backupFeeSignerPublicKey: string };
      doneSteps: ReplaceStep[];
      pending: StoredStep<ReplaceStep>[];
      startedAt: number;
    }
  | { kind: 'fee-account'; id: string; doneSteps: 'fee-account'[]; pending: StoredStep<'fee-account'>[]; startedAt: number }
  | { kind: 'protection'; id: string; credentialId: Base64Url; passkeyName: string; change: ProtectionChange; startedAt: number }
) & {
  /** The wallet it belongs to: only that wallet's session sees it or runs it. Missing in records from before; those are left alone. */
  walletAddress?: string;
};

/** Every record, by name. One of each per network. */
export interface StoredRecords {
  lastAccount: LastAccount;
  creation: UnfinishedCreation;
  submissions: StoredSubmission[];
  operations: StoredOperation[];
  rpc: RpcChoice;
  /** How far under its quote a swap may land, in basis points. */
  swapMargin: SwapMargin;
  /** One for each wallet at most. */
  signedSwaps: SignedSwap[];
}

export type RecordName = keyof StoredRecords;

/** Bumped when a record's shape changes incompatibly; older data is then ignored, newer data left alone. */
export const STORE_VERSION = 2;

export type { NetworkId };

/**
 * No field of any stored record may look like a secret. If this line stops
 * compiling, a record gained such a field: remove it.
 */
export type StoredRecordsHoldNoSecrets = AssertNone<SecretFieldNames<StoredRecords>>;
