/**
 * Section 5: signer `key_data` on the smart account.
 *
 * P-256 passkey:   `public_key(65) || fee_pk(32) || credential_id(1..159)`
 * ML-DSA passkey:  `sha256(ml_dsa_public_key)(32) || 0x01 || param(1) || 0x03 || fee_pk(32) || credential_id(1..189)`
 * Raw ML-DSA key:  `sha256(ml_dsa_public_key)(32) || 0x01 || param(1) || role(1) || extra`
 *                  extra = `backup_fee_signer_pk(32) || fee_account_pk(32)` for a recovery
 *                  code, empty for hardening.
 */
import { p256 } from '@noble/curves/nist.js';
import { concatBytes } from './bytes.ts';
import {
  ED25519_PUBLIC_KEY_LENGTH,
  KEY_DATA,
  ML_DSA_PARAM_BYTE,
  ML_DSA_ROLE_BYTE,
  type MlDsaParam,
  type MlDsaRole,
} from './constants.ts';
import { ManateeError, assertLength } from './errors.ts';
import { mlDsaParamOfPublicKey, mlDsaPublicKeyHash } from './keys.ts';
import { type PasskeyPublicKey, passkeyPublicKey } from './passkey-key.ts';

// --- Passkeys ---

/** A P-256 passkey's `key_data`, read: the key itself is in it. */
export interface P256PasskeyKeyData {
  readonly algorithm: 'P-256';
  /** Uncompressed SEC1 point, 65 bytes, starting with 0x04. */
  readonly publicKey: Uint8Array;
  /** This passkey's fee key public key (Ed25519). */
  readonly feePublicKey: Uint8Array;
  /** 1..159 bytes. */
  readonly credentialId: Uint8Array;
}

/** An ML-DSA passkey's `key_data`, read: only the key's hash is in it (the key is in the registry). */
export interface MlDsaPasskeyKeyData {
  readonly algorithm: MlDsaParam;
  /** `sha256(public_key)`. */
  readonly publicKeyHash: Uint8Array;
  readonly feePublicKey: Uint8Array;
  /** 1..189 bytes. */
  readonly credentialId: Uint8Array;
}

/** A passkey's `key_data`, read, by algorithm. */
export type PasskeyKeyData = P256PasskeyKeyData | MlDsaPasskeyKeyData;

/** What a passkey's `key_data` is built from. */
export interface PasskeyKeyFields {
  readonly publicKey: PasskeyPublicKey;
  readonly feePublicKey: Uint8Array;
  readonly credentialId: Uint8Array;
}

/** Throws unless `publicKey` is a 65-byte uncompressed SEC1 point on P-256. */
export function assertP256PublicKey(publicKey: Uint8Array): void {
  assertLength(publicKey, KEY_DATA.p256PublicKeyLength, 'P-256 public key');
  if (publicKey[0] !== 0x04) {
    throw new ManateeError('invalid-public-key', 'P-256 public key must be uncompressed (0x04…)');
  }
  try {
    p256.Point.fromBytes(publicKey).assertValidity();
  } catch {
    throw new ManateeError('invalid-public-key', 'P-256 public key is not a point on the curve');
  }
}

function checkCredentialId(credentialId: Uint8Array, max: number = KEY_DATA.credentialIdMaxLength): void {
  if (!(credentialId instanceof Uint8Array) || credentialId.length < KEY_DATA.credentialIdMinLength || credentialId.length > max) {
    throw new ManateeError('invalid-length', `credential id must be ${KEY_DATA.credentialIdMinLength}..${max} bytes`);
  }
}

/**
 * A passkey's `key_data`, by its key's algorithm: P-256 on the P-256
 * verifier's layout, ML-DSA on the ML-DSA passkey verifier's (the key's hash,
 * its parameter set, role 0x03). The key is checked again here.
 */
export function buildPasskeyKeyData(fields: PasskeyKeyFields): Uint8Array {
  const key = passkeyPublicKey(fields.publicKey.algorithm, fields.publicKey.bytes);
  assertLength(fields.feePublicKey, ED25519_PUBLIC_KEY_LENGTH, 'fee public key');
  if (key.algorithm === 'P-256') {
    checkCredentialId(fields.credentialId);
    return concatBytes(key.bytes, fields.feePublicKey, fields.credentialId);
  }
  checkCredentialId(fields.credentialId, KEY_DATA.mlDsaPasskeyCredentialIdMaxLength);
  return concatBytes(
    mlDsaPublicKeyHash(key.bytes),
    new Uint8Array([KEY_DATA.mlDsaLayoutVersion, ML_DSA_PARAM_BYTE[key.algorithm], KEY_DATA.mlDsaPasskeyRole]),
    fields.feePublicKey,
    fields.credentialId,
  );
}

/** A P-256 passkey's `key_data` (P-256 passkey verifier), strictly. */
export function parsePasskeyKeyData(keyData: Uint8Array): P256PasskeyKeyData {
  const head = KEY_DATA.p256PublicKeyLength + ED25519_PUBLIC_KEY_LENGTH;
  if (keyData.length < head + KEY_DATA.credentialIdMinLength || keyData.length > KEY_DATA.maxLength) {
    throw new ManateeError(
      'invalid-length',
      `P-256 key_data must be ${head + 1}..${KEY_DATA.maxLength} bytes, got ${keyData.length}`,
    );
  }
  const publicKey = keyData.slice(0, KEY_DATA.p256PublicKeyLength);
  assertP256PublicKey(publicKey);
  return {
    algorithm: 'P-256',
    publicKey,
    feePublicKey: keyData.slice(KEY_DATA.p256PublicKeyLength, head),
    credentialId: keyData.slice(head),
  };
}

const ML_DSA_PASSKEY_HEAD = KEY_DATA.mlDsaHashLength + 3 + ED25519_PUBLIC_KEY_LENGTH;

/**
 * An ML-DSA passkey's `key_data` (ML-DSA passkey verifier), strictly: 68 to
 * 256 bytes, layout 0x01, a known parameter set, role 0x03.
 */
export function parseMlDsaPasskeyKeyData(keyData: Uint8Array): MlDsaPasskeyKeyData {
  if (keyData.length <= ML_DSA_PASSKEY_HEAD || keyData.length > KEY_DATA.maxLength) {
    throw new ManateeError('invalid-length', `ML-DSA passkey key_data must be ${ML_DSA_PASSKEY_HEAD + 1}..${KEY_DATA.maxLength} bytes, got ${keyData.length}`);
  }
  const at = KEY_DATA.mlDsaHashLength;
  if (keyData[at] !== KEY_DATA.mlDsaLayoutVersion) {
    throw new ManateeError('unknown-version', `unknown ML-DSA key_data layout version ${keyData[at]}`);
  }
  const algorithm = lookup(ML_DSA_PARAM_BYTE, keyData[at + 1] ?? -1);
  if (algorithm === undefined) throw new ManateeError('invalid-field', `unknown ML-DSA param byte ${keyData[at + 1]}`);
  if (keyData[at + 2] !== KEY_DATA.mlDsaPasskeyRole) {
    throw new ManateeError('invalid-field', `role byte ${keyData[at + 2]} is not a passkey's`);
  }
  return {
    algorithm,
    publicKeyHash: keyData.slice(0, at),
    feePublicKey: keyData.slice(at + 3, ML_DSA_PASSKEY_HEAD),
    credentialId: keyData.slice(ML_DSA_PASSKEY_HEAD),
  };
}

// --- Raw ML-DSA key ---

export type MlDsaKeyDataFields =
  | {
      readonly role: 'recovery';
      readonly publicKey: Uint8Array;
      readonly backupFeeSignerPublicKey: Uint8Array;
      readonly feeAccountPublicKey: Uint8Array;
    }
  | { readonly role: 'hardening'; readonly publicKey: Uint8Array };

export type ParsedMlDsaKeyData =
  | {
      readonly role: 'recovery';
      readonly version: typeof KEY_DATA.mlDsaLayoutVersion;
      readonly param: MlDsaParam;
      readonly publicKeyHash: Uint8Array;
      readonly backupFeeSignerPublicKey: Uint8Array;
      readonly feeAccountPublicKey: Uint8Array;
    }
  | {
      readonly role: 'hardening';
      readonly version: typeof KEY_DATA.mlDsaLayoutVersion;
      readonly param: MlDsaParam;
      readonly publicKeyHash: Uint8Array;
    };

const ML_DSA_HEADER = KEY_DATA.mlDsaHashLength + 3;
const RECOVERY_EXTRA = 2 * ED25519_PUBLIC_KEY_LENGTH;

/** Builds the key_data from the full public key; the parameter set is read from its length. */
export function buildMlDsaKeyData(fields: MlDsaKeyDataFields): Uint8Array {
  const param = mlDsaParamOfPublicKey(fields.publicKey);
  const head = concatBytes(
    mlDsaPublicKeyHash(fields.publicKey),
    new Uint8Array([KEY_DATA.mlDsaLayoutVersion, ML_DSA_PARAM_BYTE[param], ML_DSA_ROLE_BYTE[fields.role]]),
  );
  if (fields.role === 'hardening') return head;
  assertLength(fields.backupFeeSignerPublicKey, ED25519_PUBLIC_KEY_LENGTH, 'backup fee signer public key');
  assertLength(fields.feeAccountPublicKey, ED25519_PUBLIC_KEY_LENGTH, 'fee account public key');
  return concatBytes(head, fields.backupFeeSignerPublicKey, fields.feeAccountPublicKey);
}

/**
 * A hardening signer's `key_data` from its key's hash alone (what an add
 * request carries): the hardening key is ML-DSA-87 (section 3).
 */
export function buildHardeningKeyData(publicKeyHash: Uint8Array): Uint8Array {
  assertLength(publicKeyHash, KEY_DATA.mlDsaHashLength, 'hardening key hash');
  return concatBytes(
    publicKeyHash,
    new Uint8Array([KEY_DATA.mlDsaLayoutVersion, ML_DSA_PARAM_BYTE['ML-DSA-87'], ML_DSA_ROLE_BYTE.hardening]),
  );
}

function lookup<K extends string>(table: Readonly<Record<K, number>>, byte: number): K | undefined {
  return (Object.keys(table) as K[]).find((k) => table[k] === byte);
}

/**
 * Parses an ML-DSA key_data. Rejects an unknown layout version, parameter set
 * or role, and any length other than 99 (recovery) or 35 (hardening).
 */
export function parseMlDsaKeyData(keyData: Uint8Array): ParsedMlDsaKeyData {
  if (keyData.length < ML_DSA_HEADER) {
    throw new ManateeError('invalid-length', `ML-DSA key_data is at least ${ML_DSA_HEADER} bytes`);
  }
  const at = KEY_DATA.mlDsaHashLength;
  const [version, paramByte, roleByte] = [keyData[at] ?? -1, keyData[at + 1] ?? -1, keyData[at + 2] ?? -1];
  if (version !== KEY_DATA.mlDsaLayoutVersion) {
    throw new ManateeError('unknown-version', `unknown ML-DSA key_data layout version ${version}`);
  }
  const param = lookup(ML_DSA_PARAM_BYTE, paramByte);
  if (param === undefined) throw new ManateeError('invalid-field', `unknown ML-DSA param byte ${paramByte}`);
  const role: MlDsaRole | undefined = lookup(ML_DSA_ROLE_BYTE, roleByte);
  if (role === undefined) throw new ManateeError('invalid-field', `unknown ML-DSA role byte ${roleByte}`);
  const publicKeyHash = keyData.slice(0, KEY_DATA.mlDsaHashLength);
  if (role === 'hardening') {
    assertLength(keyData, ML_DSA_HEADER, 'hardening key_data');
    return { role, version: KEY_DATA.mlDsaLayoutVersion, param, publicKeyHash };
  }
  assertLength(keyData, ML_DSA_HEADER + RECOVERY_EXTRA, 'recovery key_data');
  return {
    role,
    version: KEY_DATA.mlDsaLayoutVersion,
    param,
    publicKeyHash,
    backupFeeSignerPublicKey: keyData.slice(ML_DSA_HEADER, ML_DSA_HEADER + ED25519_PUBLIC_KEY_LENGTH),
    feeAccountPublicKey: keyData.slice(ML_DSA_HEADER + ED25519_PUBLIC_KEY_LENGTH),
  };
}
