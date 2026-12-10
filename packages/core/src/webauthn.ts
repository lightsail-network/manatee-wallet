/**
 * Section 10: passkey signatures, P-256 and ML-DSA.
 *
 * - `sig_data` from a WebAuthn assertion: the XDR of
 *   `{authenticator_data, client_data, signature}`, with the browser's DER
 *   signature turned into `r || s` with a low `s`.
 * - The checks the chain does not make (origin, RP ID), together with the
 *   ones it does, for the wallet to run locally.
 */
import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_dsa44, ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { base64urlnopad, utf8 } from '@scure/base';
import { equalBytes } from './bytes.ts';
import { ManateeError, assertLength } from './errors.ts';
import { KEY_DATA, ML_DSA_SIZES, type MlDsaParam } from './constants.ts';
import { type PasskeyPublicKey, passkeyPublicKey } from './passkey-key.ts';
import { encodeScVal, scvBytes, scvStruct } from './xdr/scval.ts';

/** The order of the P-256 group. */
export const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const HALF_ORDER = P256_ORDER >> 1n;

/** Authenticator data flag bits. */
export const AUTHENTICATOR_FLAGS = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10 } as const;

/** The verifier's limits. */
export const WEBAUTHN_LIMITS = { maxClientData: 1024, minAuthenticatorData: 37 } as const;

const fail = (message: string): never => {
  throw new ManateeError('invalid-signature', message);
};

function toBigInt(bytes: Uint8Array): bigint {
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  return v;
}

function to32(v: bigint): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/**
 * Parses a DER `ECDSA-Sig-Value` (`SEQUENCE { r INTEGER, s INTEGER }`) and
 * returns `r || s`, 32 bytes each, with `s` replaced by `n - s` when
 * `s > n/2`. Strict DER: short-form lengths, minimal positive integers, no
 * trailing bytes, and `0 < r, s < n`.
 */
export function derSignatureToCompact(der: Uint8Array): Uint8Array {
  let pos = 0;
  const byte = (): number => {
    const b = der[pos++];
    return b === undefined ? fail('DER signature truncated') : b;
  };
  const integer = (): bigint => {
    if (byte() !== 0x02) fail('DER: expected INTEGER');
    const len = byte();
    if (len === 0 || len > 33) fail('DER: bad INTEGER length');
    if (pos + len > der.length) fail('DER signature truncated');
    const content = der.subarray(pos, pos + len);
    pos += len;
    const first = content[0] ?? 0;
    if (first & 0x80) fail('DER: negative INTEGER');
    if (len > 1 && first === 0 && ((content[1] ?? 0) & 0x80) === 0) fail('DER: non-minimal INTEGER');
    const v = toBigInt(content);
    if (v === 0n || v >= P256_ORDER) fail('DER: value out of range');
    return v;
  };
  if (byte() !== 0x30) fail('DER: expected SEQUENCE');
  const seqLen = byte();
  if (seqLen & 0x80) fail('DER: long-form length');
  if (seqLen !== der.length - 2) fail('DER: SEQUENCE length does not match');
  const r = integer();
  let s = integer();
  if (pos !== der.length) fail('DER: trailing bytes');
  if (s > HALF_ORDER) s = P256_ORDER - s;
  const out = new Uint8Array(64);
  out.set(to32(r), 0);
  out.set(to32(s), 32);
  return out;
}

/** `r || s` with `s` brought into the lower half (for signatures already in compact form). */
export function normaliseCompactSignature(signature: Uint8Array): Uint8Array {
  assertLength(signature, 64, 'P-256 signature');
  const r = toBigInt(signature.subarray(0, 32));
  let s = toBigInt(signature.subarray(32));
  if (r === 0n || r >= P256_ORDER || s === 0n || s >= P256_ORDER) fail('signature value out of range');
  if (s > HALF_ORDER) s = P256_ORDER - s;
  const out = signature.slice();
  out.set(to32(s), 32);
  return out;
}

export interface WebAuthnAssertion {
  readonly authenticatorData: Uint8Array;
  /** `clientDataJSON`, exactly as the browser returned it. */
  readonly clientDataJSON: Uint8Array;
  /** As the browser returns it: DER for P-256, the raw signature for ML-DSA. */
  readonly signature: Uint8Array;
}

/** The P-256 passkey `sig_data`: XDR of `{authenticator_data, client_data, signature: r || s}`. */
export function passkeySigData(assertion: WebAuthnAssertion): Uint8Array {
  if (assertion.clientDataJSON.length > WEBAUTHN_LIMITS.maxClientData)
    fail('clientDataJSON longer than 1024 bytes');
  if (assertion.authenticatorData.length < WEBAUTHN_LIMITS.minAuthenticatorData)
    fail('authenticator data shorter than 37 bytes');
  return encodeScVal(
    scvStruct({
      authenticator_data: scvBytes(assertion.authenticatorData),
      client_data: scvBytes(assertion.clientDataJSON),
      signature: scvBytes(derSignatureToCompact(assertion.signature)),
    }),
  );
}

/** `SHA-256(rpId)`, the first 32 bytes of authenticator data. */
export function rpIdHash(rpId: string): Uint8Array {
  return sha256(utf8ToBytes(rpId));
}

/** The message a passkey signs: `SHA-256(authenticator_data || SHA-256(clientDataJSON))`. */
export function assertionMessageHash(authenticatorData: Uint8Array, clientDataJSON: Uint8Array): Uint8Array {
  return sha256(new Uint8Array([...authenticatorData, ...sha256(clientDataJSON)]));
}

/** Verifies a P-256 assertion signature (compact, low or high `s`) against a 65-byte public key. */
export function verifyPasskeySignature(
  publicKey: Uint8Array,
  authenticatorData: Uint8Array,
  clientDataJSON: Uint8Array,
  compactSignature: Uint8Array,
): boolean {
  if (publicKey.length !== KEY_DATA.p256PublicKeyLength || compactSignature.length !== 64) return false;
  try {
    return p256.verify(compactSignature, assertionMessageHash(authenticatorData, clientDataJSON), publicKey, {
      prehash: false,
      lowS: false,
    });
  } catch {
    return false;
  }
}

const ML_DSA = { 'ML-DSA-44': ml_dsa44, 'ML-DSA-65': ml_dsa65, 'ML-DSA-87': ml_dsa87 } as const;

/** What a passkey signs, unhashed: `authenticator_data || SHA-256(clientDataJSON)`. */
export function assertionMessage(authenticatorData: Uint8Array, clientDataJSON: Uint8Array): Uint8Array {
  const out = new Uint8Array(authenticatorData.length + 32);
  out.set(authenticatorData, 0);
  out.set(sha256(clientDataJSON), authenticatorData.length);
  return out;
}

/**
 * Verifies an ML-DSA passkey's assertion signature (RFC 9964): pure ML-DSA
 * with an empty context over `authenticator_data || SHA-256(clientDataJSON)`.
 * The key and signature must both be of `param`. Never throws.
 */
export function verifyMlDsaPasskeySignature(
  param: MlDsaParam,
  publicKey: Uint8Array,
  authenticatorData: Uint8Array,
  clientDataJSON: Uint8Array,
  signature: Uint8Array,
): boolean {
  const size = ML_DSA_SIZES[param];
  if (size === undefined || publicKey.length !== size.publicKey || signature.length !== size.signature) return false;
  try {
    return ML_DSA[param].verify(signature, assertionMessage(authenticatorData, clientDataJSON), publicKey);
  } catch {
    return false;
  }
}

/**
 * The ML-DSA passkey `sig_data`: XDR of
 * `{authenticator_data, client_data, public_key, signature}`, the signature
 * as the authenticator returned it. Lengths are checked against the key's
 * parameter set and the verifier's limits.
 */
export function mlDsaPasskeySigData(params: {
  readonly publicKey: PasskeyPublicKey;
  readonly authenticatorData: Uint8Array;
  readonly clientDataJSON: Uint8Array;
  readonly signature: Uint8Array;
}): Uint8Array {
  const key = params.publicKey;
  if (key.algorithm === 'P-256') fail('not an ML-DSA passkey key');
  const param = key.algorithm as MlDsaParam;
  if (key.bytes.length !== ML_DSA_SIZES[param].publicKey) fail(`an ${param} public key is ${ML_DSA_SIZES[param].publicKey} bytes`);
  if (params.signature.length !== ML_DSA_SIZES[param].signature) fail(`an ${param} signature is ${ML_DSA_SIZES[param].signature} bytes`);
  if (params.clientDataJSON.length > WEBAUTHN_LIMITS.maxClientData) fail('clientDataJSON longer than 1024 bytes');
  if (params.authenticatorData.length < WEBAUTHN_LIMITS.minAuthenticatorData) fail('authenticator data shorter than 37 bytes');
  return encodeScVal(
    scvStruct({
      authenticator_data: scvBytes(params.authenticatorData),
      client_data: scvBytes(params.clientDataJSON),
      public_key: scvBytes(key.bytes),
      signature: scvBytes(params.signature),
    }),
  );
}

/**
 * Whether an assertion's signature verifies for a passkey key, by its
 * algorithm: P-256 from the browser's DER signature (strict DER), ML-DSA
 * from the raw signature. Never throws.
 */
export function verifyPasskeyAssertion(publicKey: PasskeyPublicKey, assertion: WebAuthnAssertion): boolean {
  try {
    const key = passkeyPublicKey(publicKey.algorithm, publicKey.bytes);
    if (key.algorithm === 'P-256') {
      return verifyPasskeySignature(key.bytes, assertion.authenticatorData, assertion.clientDataJSON, derSignatureToCompact(assertion.signature));
    }
    return verifyMlDsaPasskeySignature(key.algorithm, key.bytes, assertion.authenticatorData, assertion.clientDataJSON, assertion.signature);
  } catch {
    return false;
  }
}

/** The `sig_data` of an assertion, by the key's algorithm (`passkeySigData` or `mlDsaPasskeySigData`). */
export function passkeyAssertionSigData(publicKey: PasskeyPublicKey, assertion: WebAuthnAssertion): Uint8Array {
  return publicKey.algorithm === 'P-256' ? passkeySigData(assertion) : mlDsaPasskeySigData({ publicKey, ...assertion });
}

export type AssertionProblem =
  | 'client-data-too-long'
  | 'client-data-json'
  | 'type'
  | 'challenge'
  | 'origin'
  | 'cross-origin'
  | 'authenticator-data-too-short'
  | 'rp-id-hash'
  | 'user-present'
  | 'user-verified'
  | 'backup-state';

export interface AssertionCheck {
  readonly ok: boolean;
  readonly problems: readonly AssertionProblem[];
}

/** Whether the keys of a JSON object (text without escapes) are each there once, at its top level. */
function uniqueTopLevelKeys(json: string): boolean {
  const keys = new Set<string>();
  let depth = 0;
  let expectKey = false;
  for (let i = 0; i < json.length; i++) {
    const ch = json[i];
    if (ch === '"') {
      const end = json.indexOf('"', i + 1);
      if (end < 0) return false;
      if (depth === 1 && expectKey) {
        const key = json.slice(i + 1, end);
        if (keys.has(key)) return false;
        keys.add(key);
        expectKey = false;
      }
      i = end;
    } else if (ch === '{' || ch === '[') {
      depth++;
      expectKey = ch === '{' && depth === 1;
    } else if (ch === '}' || ch === ']') {
      depth--;
    } else if (ch === ',' && depth === 1) {
      expectKey = true;
    }
  }
  return true;
}

/**
 * Checks a WebAuthn response locally: everything the P-256 passkey verifier checks,
 * plus the origin, `crossOrigin` and the RP ID hash, which it does not.
 * `type` is `webauthn.get` for an assertion and `webauthn.create` for a new
 * passkey's attestation.
 */
export function checkAssertion(params: {
  readonly authenticatorData: Uint8Array;
  readonly clientDataJSON: Uint8Array;
  readonly challenge: Uint8Array;
  readonly origin: string;
  readonly rpId: string;
  readonly type?: 'webauthn.get' | 'webauthn.create';
}): AssertionCheck {
  const problems: AssertionProblem[] = [];
  const { authenticatorData: ad, clientDataJSON } = params;

  if (clientDataJSON.length > WEBAUTHN_LIMITS.maxClientData) problems.push('client-data-too-long');
  let client: Record<string, unknown> | null = null;
  try {
    const text = utf8.encode(clientDataJSON);
    const parsed: unknown = JSON.parse(text);
    // The verifier on the chain reads the JSON without decoding escapes and
    // refuses repeated keys; a browser writes neither here. Refuse both, so
    // that nothing passes here that reads differently there.
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && !text.includes('\\') && uniqueTopLevelKeys(text))
      client = parsed as Record<string, unknown>;
  } catch {
    client = null;
  }
  if (client === null) {
    problems.push('client-data-json');
  } else {
    if (client['type'] !== (params.type ?? 'webauthn.get')) problems.push('type');
    if (client['challenge'] !== base64urlnopad.encode(params.challenge)) problems.push('challenge');
    if (client['origin'] !== params.origin) problems.push('origin');
    if (client['crossOrigin'] !== undefined && client['crossOrigin'] !== false) problems.push('cross-origin');
    // WebAuthn level 3: present only for a ceremony inside a frame of another site.
    if (client['topOrigin'] !== undefined) problems.push('cross-origin');
  }

  if (ad.length < WEBAUTHN_LIMITS.minAuthenticatorData) {
    problems.push('authenticator-data-too-short');
  } else {
    if (!equalBytes(ad.subarray(0, 32), rpIdHash(params.rpId))) problems.push('rp-id-hash');
    const flags = ad[32] ?? 0;
    if (!(flags & AUTHENTICATOR_FLAGS.UP)) problems.push('user-present');
    if (!(flags & AUTHENTICATOR_FLAGS.UV)) problems.push('user-verified');
    if (flags & AUTHENTICATOR_FLAGS.BS && !(flags & AUTHENTICATOR_FLAGS.BE)) problems.push('backup-state');
  }
  return { ok: problems.length === 0, problems };
}
