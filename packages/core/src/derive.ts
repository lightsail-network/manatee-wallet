/**
 * Sections 2 and 3: keys derived from the recovery code's `seed64` and from a
 * passkey's PRF output.
 *
 * `seed = HKDF-SHA-512(ikm, salt = empty, info, L = 32)` (RFC 5869). An empty
 * salt is the same as 64 zero bytes, since HMAC zero-pads its key.
 *
 * The `derive…Seed` functions return the 32-byte seed; the `derive…KeyPair`
 * functions return the key pair and wipe the intermediate seed (for Ed25519 the
 * seed *is* the private key, returned as `secretKey`).
 */
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { ascii, concatBytes, wipe } from './bytes.ts';
import {
  CONTRACT_ID_LENGTH,
  FEE_KEY_INDEX,
  HKDF_OUTPUT_LENGTH,
  INFO,
  PRF_OUTPUT_LENGTH,
  RECOVERY_CODE,
} from './constants.ts';
import { assertLength } from './errors.ts';
import {
  type Ed25519KeyPair,
  type MlDsaKeyPair,
  ed25519KeyPairFromSeed,
  mlDsaKeyPairFromSeed,
} from './keys.ts';

const EMPTY_SALT = new Uint8Array(0);

/** `HKDF-SHA-512(ikm, salt = empty, info, 32)`. */
export function hkdfSeed(ikm: Uint8Array, info: Uint8Array): Uint8Array {
  return hkdf(sha512, ikm, EMPTY_SALT, info, HKDF_OUTPUT_LENGTH);
}

function fromSeed64(seed64: Uint8Array, info: string): Uint8Array {
  assertLength(seed64, RECOVERY_CODE.seedLength, 'seed64');
  return hkdfSeed(seed64, ascii(info));
}

/** `info` of the hardening key: `"manatee-wallet/hardening/ml-dsa-87/v1" || contract_id`. */
export function hardeningInfo(contractId: Uint8Array): Uint8Array {
  assertLength(contractId, CONTRACT_ID_LENGTH, 'contract id');
  return concatBytes(ascii(INFO.hardeningPrefix), contractId);
}

/** `info` of the fee key: `"manatee-wallet/fee/ed25519/v1" || contract_id || index(1)`. */
export function feeInfo(contractId: Uint8Array, index: number = FEE_KEY_INDEX): Uint8Array {
  assertLength(contractId, CONTRACT_ID_LENGTH, 'contract id');
  if (!Number.isInteger(index) || index < 0 || index > 0xff) {
    throw new RangeError('fee key index must be a byte');
  }
  return concatBytes(ascii(INFO.feePrefix), contractId, new Uint8Array([index]));
}

// --- Section 2: from the recovery code ---

export function deriveRecoverySigningSeed(seed64: Uint8Array): Uint8Array {
  return fromSeed64(seed64, INFO.recoverySigning);
}

export function deriveLookupSeed(seed64: Uint8Array): Uint8Array {
  return fromSeed64(seed64, INFO.lookup);
}

export function deriveBackupFeeSignerSeed(seed64: Uint8Array): Uint8Array {
  return fromSeed64(seed64, INFO.backupFeeSigner);
}

/** Recovery signing key: ML-DSA-87, a signer on the smart account. */
export function deriveRecoverySigningKeyPair(seed64: Uint8Array): MlDsaKeyPair {
  const seed = deriveRecoverySigningSeed(seed64);
  try {
    return mlDsaKeyPairFromSeed(seed, 'ML-DSA-87');
  } finally {
    wipe(seed);
  }
}

/** Lookup key: Ed25519, the key of the recovery index entry. */
export function deriveLookupKeyPair(seed64: Uint8Array): Ed25519KeyPair {
  const seed = deriveLookupSeed(seed64);
  try {
    return ed25519KeyPairFromSeed(seed);
  } finally {
    wipe(seed);
  }
}

/** Backup fee signer: Ed25519, a signer on the fee account. */
export function deriveBackupFeeSignerKeyPair(seed64: Uint8Array): Ed25519KeyPair {
  const seed = deriveBackupFeeSignerSeed(seed64);
  try {
    return ed25519KeyPairFromSeed(seed);
  } finally {
    wipe(seed);
  }
}

export interface RecoveryKeys {
  readonly signing: MlDsaKeyPair;
  readonly lookup: Ed25519KeyPair;
  readonly backupFeeSigner: Ed25519KeyPair;
}

/** All three keys of section 2. */
export function deriveRecoveryKeys(seed64: Uint8Array): RecoveryKeys {
  const made: Uint8Array[] = [];
  try {
    const signing = deriveRecoverySigningKeyPair(seed64);
    made.push(signing.secretKey);
    const lookup = deriveLookupKeyPair(seed64);
    made.push(lookup.secretKey);
    return { signing, lookup, backupFeeSigner: deriveBackupFeeSignerKeyPair(seed64) };
  } catch (e) {
    // Keys already made are not returned: nobody else could wipe them.
    wipe(...made);
    throw e;
  }
}

// --- Section 3: from a passkey's PRF output ---

export function deriveHardeningSeed(prf: Uint8Array, contractId: Uint8Array): Uint8Array {
  assertLength(prf, PRF_OUTPUT_LENGTH, 'PRF output');
  return hkdfSeed(prf, hardeningInfo(contractId));
}

export function deriveFeeSeed(
  prf: Uint8Array,
  contractId: Uint8Array,
  index: number = FEE_KEY_INDEX,
): Uint8Array {
  assertLength(prf, PRF_OUTPUT_LENGTH, 'PRF output');
  return hkdfSeed(prf, feeInfo(contractId, index));
}

/** Hardening key: ML-DSA-87, the second signer of a passkey with post-quantum protection. */
export function deriveHardeningKeyPair(prf: Uint8Array, contractId: Uint8Array): MlDsaKeyPair {
  const seed = deriveHardeningSeed(prf, contractId);
  try {
    return mlDsaKeyPairFromSeed(seed, 'ML-DSA-87');
  } finally {
    wipe(seed);
  }
}

/** Fee key: Ed25519, a signer on the fee account. */
export function deriveFeeKeyPair(
  prf: Uint8Array,
  contractId: Uint8Array,
  index: number = FEE_KEY_INDEX,
): Ed25519KeyPair {
  const seed = deriveFeeSeed(prf, contractId, index);
  try {
    return ed25519KeyPairFromSeed(seed);
  } finally {
    wipe(seed);
  }
}
