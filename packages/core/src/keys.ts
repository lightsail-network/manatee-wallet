/**
 * Key pairs from 32-byte seeds, and the signing operations the spec uses.
 *
 * Ed25519: RFC 8032; the 32-byte seed is the private key.
 * ML-DSA: FIPS 204 (August 2024); `keygen(seed)` is `KeyGen_internal(ξ = seed)`.
 * Signing is hedged (FIPS 204 default, randomness from `crypto.getRandomValues`)
 * unless `deterministic` is set, which uses `rnd = 0^32`.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_dsa44, ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { ascii } from './bytes.ts';
import {
  AUTH_DIGEST_LENGTH,
  ED25519_PUBLIC_KEY_LENGTH,
  ED25519_SECRET_KEY_LENGTH,
  ED25519_SIGNATURE_LENGTH,
  ML_DSA_CONTEXT,
  ML_DSA_SIZES,
  type MlDsaParam,
} from './constants.ts';
import { ManateeError, assertLength } from './errors.ts';
import { encodeAccountAddress } from './strkey.ts';

export interface Ed25519KeyPair {
  readonly publicKey: Uint8Array;
  /** The 32-byte RFC 8032 private key (seed). */
  readonly secretKey: Uint8Array;
}

export interface MlDsaKeyPair {
  readonly param: MlDsaParam;
  readonly publicKey: Uint8Array;
  readonly secretKey: Uint8Array;
}

/** Ed25519 key pair whose private key is a copy of `seed`. */
export function ed25519KeyPairFromSeed(seed: Uint8Array): Ed25519KeyPair {
  assertLength(seed, ED25519_SECRET_KEY_LENGTH, 'Ed25519 seed');
  const secretKey = seed.slice();
  return { publicKey: ed25519.getPublicKey(secretKey), secretKey };
}

export function ed25519Sign(secretKey: Uint8Array, message: Uint8Array): Uint8Array {
  assertLength(secretKey, ED25519_SECRET_KEY_LENGTH, 'Ed25519 secret key');
  return ed25519.sign(message, secretKey);
}

/**
 * Whether 32 bytes are the canonical encoding of an Ed25519 point that is not
 * of small order: a key a signature can mean something for.
 */
export function isStrictEd25519Point(bytes: Uint8Array): boolean {
  if (bytes.length !== ED25519_PUBLIC_KEY_LENGTH) return false;
  try {
    return !ed25519.Point.fromBytes(bytes, false).isSmallOrder();
  } catch {
    return false;
  }
}

/**
 * Strict verification, as the network's `ed25519_verify` (`verify_strict`):
 * canonical encodings only (no ZIP-215), and neither the key nor `R` of small
 * order, so that no key verifies a signature for every message.
 */
export function ed25519Verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  if (signature.length !== ED25519_SIGNATURE_LENGTH) return false;
  if (!isStrictEd25519Point(publicKey) || !isStrictEd25519Point(signature.subarray(0, 32))) return false;
  try {
    return ed25519.verify(signature, message, publicKey, { zip215: false });
  } catch {
    return false;
  }
}

/** `G…` address of an Ed25519 public key (re-exported here for discoverability). */
export const ed25519PublicKeyToAddress = encodeAccountAddress;

const ML_DSA = { 'ML-DSA-44': ml_dsa44, 'ML-DSA-65': ml_dsa65, 'ML-DSA-87': ml_dsa87 } as const;
const PARAMS: readonly MlDsaParam[] = ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'];

function paramBy(field: 'publicKey' | 'secretKey', length: number): MlDsaParam | undefined {
  return PARAMS.find((p) => ML_DSA_SIZES[p][field] === length);
}

/** The parameter set of an ML-DSA public key, from its length. */
export function mlDsaParamOfPublicKey(publicKey: Uint8Array): MlDsaParam {
  const param = paramBy('publicKey', publicKey.length);
  if (param === undefined) {
    throw new ManateeError('invalid-length', `no ML-DSA public key is ${publicKey.length} bytes`);
  }
  return param;
}

/** FIPS 204 `KeyGen_internal(seed)`. The spec uses ML-DSA-87 for both of its ML-DSA keys. */
export function mlDsaKeyPairFromSeed(seed: Uint8Array, param: MlDsaParam = 'ML-DSA-87'): MlDsaKeyPair {
  assertLength(seed, 32, 'ML-DSA seed');
  const { publicKey, secretKey } = ML_DSA[param].keygen(seed);
  return { param, publicKey, secretKey };
}

/** `sha256(ml_dsa_public_key)`: what the verifier compares, and the first 32 bytes of `key_data`. */
export function mlDsaPublicKeyHash(publicKey: Uint8Array): Uint8Array {
  mlDsaParamOfPublicKey(publicKey);
  return sha256(publicKey);
}

const CONTEXT = ascii(ML_DSA_CONTEXT);

/**
 * Section 6: ML-DSA signature over a 32-byte authorisation digest with the
 * context `"manatee-wallet/v1"` (pure ML-DSA, FIPS 204 Algorithm 2).
 */
export function mlDsaSignAuthDigest(
  secretKey: Uint8Array,
  digest: Uint8Array,
  options: { readonly deterministic?: boolean } = {},
): Uint8Array {
  assertLength(digest, AUTH_DIGEST_LENGTH, 'authorisation digest');
  const param = paramBy('secretKey', secretKey.length);
  if (param === undefined) {
    throw new ManateeError('invalid-length', `no ML-DSA secret key is ${secretKey.length} bytes`);
  }
  return ML_DSA[param].sign(digest, secretKey, {
    context: CONTEXT,
    ...(options.deterministic === true ? { extraEntropy: false as const } : {}),
  });
}

export function mlDsaVerifyAuthDigest(
  signature: Uint8Array,
  digest: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  if (digest.length !== AUTH_DIGEST_LENGTH) return false;
  const param = paramBy('publicKey', publicKey.length);
  if (param === undefined || signature.length !== ML_DSA_SIZES[param].signature) return false;
  try {
    return ML_DSA[param].verify(signature, digest, publicKey, { context: CONTEXT });
  } catch {
    return false;
  }
}

/**
 * Section 6: the ML-DSA verifier's `sig_data`, `public_key || signature`.
 * Both parts must be of the same parameter set.
 */
export function mlDsaSigData(publicKey: Uint8Array, signature: Uint8Array): Uint8Array {
  const param = mlDsaParamOfPublicKey(publicKey);
  if (signature.length !== ML_DSA_SIZES[param].signature) {
    throw new ManateeError(
      'invalid-length',
      `an ${param} signature is ${ML_DSA_SIZES[param].signature} bytes`,
    );
  }
  const out = new Uint8Array(publicKey.length + signature.length);
  out.set(publicKey, 0);
  out.set(signature, publicKey.length);
  return out;
}

/** Signs the authorisation digest and returns the `sig_data` for the verifier. */
export function mlDsaAuthSigData(
  keyPair: MlDsaKeyPair,
  digest: Uint8Array,
  options: { readonly deterministic?: boolean } = {},
): Uint8Array {
  return mlDsaSigData(keyPair.publicKey, mlDsaSignAuthDigest(keyPair.secretKey, digest, options));
}
