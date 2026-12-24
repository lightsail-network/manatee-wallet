// What the wallet service and creating a wallet both use: the keys a PRF
// output or a recovery code gives, why a ceremony or a step stopped, and names.

import {
  ArchivedEntriesError,
  AuthorizationExpiredError,
  AuthorizationMismatchError,
  ContractCallError,
  FeeAccountMissingError,
  FeeTooHighError,
  SharedCodeArchivedError,
} from '@manatee/chain';
import {
  type AccountView,
  type PasskeyPublicKey,
  type RecoveryKeys,
  deriveFeeSeed,
  deriveHardeningKeyPair,
  deriveRecoveryKeys,
  ed25519KeyPairFromSeed,
  hexToBytes,
  mlDsaPublicKeyHash,
  recoveryCodeToSeed64,
  wipe,
} from '@manatee/core';
import { debugNote, debugOn } from '../../debug/passkeyLog';
import { shortAddress } from '../../lib/address';
import { isNetworkFailure } from './chainConfig';
import type { FeeKey } from './feeKey';
import type { CeremonyResult } from './passkeys/PasskeyProvider';

/** What a session is opened with. */
export interface SessionStart {
  account: string;
  contractId: Uint8Array;
  credentialId: Uint8Array;
  feeKey: FeeKey;
  hardeningKeyHash: Uint8Array;
  passkeyKey: PasskeyPublicKey;
  userHandle: Uint8Array | null;
  view: AccountView;
  unknownCode: boolean;
}

/** A stored passkey key: hex bytes and its algorithm; records from before ML-DSA passkeys are P-256. */
export function storedKey(stored: { publicKey: string; algorithm?: PasskeyPublicKey['algorithm'] }): PasskeyPublicKey {
  return { algorithm: stored.algorithm ?? 'P-256', bytes: hexToBytes(stored.publicKey) };
}

/**
 * What a password manager shows as the passkey's username: the short wallet
 * address and the passkey's rule name, as "CDLV…JBFJ manatee#01". No wallet
 * or network name: the password manager titles the item with the site, which
 * says both.
 */
export function passkeyUserName(account: string, ruleName: string): string {
  return `${shortAddress(account)} ${ruleName}`;
}

/** Chain errors after which a step is stopped and can be tried again later (not a bug). */
export function stoppableChainError(error: unknown): boolean {
  return (
    isNetworkFailure(error) ||
    error instanceof ContractCallError ||
    error instanceof FeeAccountMissingError ||
    error instanceof FeeTooHighError ||
    error instanceof SharedCodeArchivedError ||
    error instanceof AuthorizationMismatchError ||
    error instanceof ArchivedEntriesError ||
    error instanceof AuthorizationExpiredError
  );
}

/** A ceremony that did not give an assertion: cancelled, or no PRF here. */
export class CeremonyStopped extends Error {
  constructor(readonly reason: 'cancelled' | 'unsupported') {
    super(`passkey ceremony ${reason}`);
    this.name = 'CeremonyStopped';
  }
}

/** The PRF output of this confirmation does not give the keys it gave before. */
export class PrfMismatch extends Error {
  constructor() {
    super('the passkey gave a different PRF output');
    this.name = 'PrfMismatch';
  }
}

/**
 * Development builds only: why a passkey ceremony ended as it did, in the
 * console, for whoever is testing a browser. Never anything secret: the
 * outcome's reason and problem only.
 */
export function diagnose(what: string, outcome: Exclude<CeremonyResult<unknown>, { ok: true }> | string): void {
  const dev = import.meta.env.DEV && import.meta.env.MODE !== 'test';
  if (!dev && !debugOn()) return;
  const reason =
    typeof outcome === 'string'
      ? outcome
      : outcome.reason === 'failed'
        ? `${outcome.problem}: ${outcome.message}`
        : outcome.reason === 'prf-unavailable' && outcome.detail
          ? `prf-unavailable (${outcome.detail})`
          : outcome.reason;
  debugNote(`${what} ended: ${reason}`);
  if (dev) console.warn(`Manatee Wallet: ${what} ended: ${reason}`);
}

/** The fee key's public key; the private key copy the derivation makes is wiped at once. */
export function feePublicKeyFromSeed(seed: Uint8Array): Uint8Array {
  const pair = ed25519KeyPairFromSeed(seed);
  wipe(pair.secretKey);
  return pair.publicKey;
}

export function feePublicKeyOf(prf: Uint8Array, contractId: Uint8Array): Uint8Array {
  const seed = deriveFeeSeed(prf, contractId);
  const pair = ed25519KeyPairFromSeed(seed);
  wipe(seed, pair.secretKey);
  return pair.publicKey;
}

/** The SHA-256 of the hardening key from a PRF output: all its signer's key_data and an add request hold of it. */
export function hardeningKeyHashOf(prf: Uint8Array, contractId: Uint8Array): Uint8Array {
  const pair = deriveHardeningKeyPair(prf, contractId);
  wipe(pair.secretKey);
  return mlDsaPublicKeyHash(pair.publicKey);
}

export function recoveryKeysOf(words: readonly string[]): RecoveryKeys {
  const seed = recoveryCodeToSeed64(words.join(' '));
  try {
    return deriveRecoveryKeys(seed);
  } finally {
    wipe(seed);
  }
}

export function wipeRecoveryKeys(keys: RecoveryKeys): void {
  wipe(keys.signing.secretKey, keys.lookup.secretKey, keys.backupFeeSigner.secretKey);
}

export function randomBelow(n: number): number {
  const [x = 0] = crypto.getRandomValues(new Uint32Array(1));
  return x % n;
}
