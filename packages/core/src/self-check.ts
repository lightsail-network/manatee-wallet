/**
 * Checks a recovery code's keys locally, while the words are in memory,
 * instead of having the code sign something the network sees. A signature
 * the network sees would carry the ML-DSA public key (`sig_data` is
 * `public_key || signature`); the wallet keeps that key to itself until the
 * code signs a real transaction.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { ascii, wipe } from './bytes.ts';
import { type RecoveryKeys, deriveRecoveryKeys } from './derive.ts';
import { ed25519Sign, ed25519Verify, mlDsaSignAuthDigest, mlDsaVerifyAuthDigest } from './keys.ts';
import { recoveryCodeToSeed64 } from './recovery-code.ts';

/** The 32 bytes the self-check signs: never an authorisation digest of any account. */
export const RECOVERY_SELF_CHECK_DIGEST: Uint8Array = sha256(ascii('manatee-wallet/v1 recovery code self-check'));

/**
 * Whether each of the three keys signs and its public key verifies the
 * signature: the ML-DSA-87 key with the context "manatee-wallet/v1" (as for
 * the account), the lookup and backup Ed25519 keys plainly. Local only; the
 * keys are the caller's, not wiped here.
 */
export function selfCheckRecoveryKeys(keys: RecoveryKeys): boolean {
  const m = RECOVERY_SELF_CHECK_DIGEST;
  try {
    if (!mlDsaVerifyAuthDigest(mlDsaSignAuthDigest(keys.signing.secretKey, m), m, keys.signing.publicKey)) return false;
    if (!ed25519Verify(ed25519Sign(keys.lookup.secretKey, m), m, keys.lookup.publicKey)) return false;
    return ed25519Verify(ed25519Sign(keys.backupFeeSigner.secretKey, m), m, keys.backupFeeSigner.publicKey);
  } catch {
    return false;
  }
}

/** Derives the keys from the words, checks them (`selfCheckRecoveryKeys`) and wipes them. Throws for words that are not a recovery code. */
export function selfCheckRecoveryCode(words: string): boolean {
  const seed64 = recoveryCodeToSeed64(words);
  let keys: RecoveryKeys;
  try {
    keys = deriveRecoveryKeys(seed64);
  } finally {
    wipe(seed64);
  }
  try {
    return selfCheckRecoveryKeys(keys);
  } finally {
    wipe(keys.signing.secretKey, keys.lookup.secretKey, keys.backupFeeSigner.secretKey);
  }
}
