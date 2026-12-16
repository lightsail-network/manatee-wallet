/**
 * Section 14: adding a passkey from another device.
 *
 *   pairing   = network_id(32) || contract_id(32) || nonce(16)
 *   text      = "MANATEE-PAIR-1." || base64url(pairing)
 *
 *   key       = alg(1) || public_key || hardening_hash || fee_pk(32)
 *   challenge = SHA-256("manatee-wallet/add-request/v1" || pairing || key || credential_id)
 *   request   = 0x01 || key || len(1) || credential_id
 *               || len(2) || authenticator_data || len(2) || client_data || signature
 *   text      = "MANATEE-ADD-1." || base64url(request)
 *
 * One layout for every kind of passkey: `alg` is 0x01 for P-256, or the
 * parameter set byte of section 5 (0x2C, 0x41, 0x57) for ML-DSA, and fixes
 * the lengths of the key, the hardening hash (32 for P-256, none for ML-DSA)
 * and the signature. A P-256 passkey's request always carries the hash of its
 * hardening key: it is added with post-quantum protection on. The signed-in
 * device keeps the pairing code and its 10-minute, one-request lifetime; this
 * module only makes, parses and checks the texts.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlnopad } from '@scure/base';
import { ascii, concatBytes, equalBytes, secureRandomBytes } from './bytes.ts';
import { CONTRACT_ID_LENGTH, KEY_DATA, ML_DSA_PARAM_BYTE, ML_DSA_SIZES, type MlDsaParam } from './constants.ts';
import { type PasskeyAlgorithm, type PasskeyPublicKey, passkeyPublicKey } from './passkey-key.ts';
import { ManateeError, assertLength } from './errors.ts';
import { isStrictEd25519Point } from './keys.ts';
import {
  type AssertionProblem,
  P256_ORDER,
  WEBAUTHN_LIMITS,
  type WebAuthnAssertion,
  checkAssertion,
  derSignatureToCompact,
  verifyMlDsaPasskeySignature,
  verifyPasskeySignature,
} from './webauthn.ts';
import { networkId } from './xdr.ts';

export const PAIRING = {
  codePrefix: 'MANATEE-PAIR-1.',
  requestPrefix: 'MANATEE-ADD-1.',
  challengeDomain: 'manatee-wallet/add-request/v1',
  nonceLength: 16,
  length: 80,
  requestVersion: 0x01,
  /** `alg` of a P-256 passkey; an ML-DSA one has its parameter set byte (`ML_DSA_PARAM_BYTE`). */
  p256Algorithm: 0x01,
  /** The length of a P-256 passkey's `hardening_hash`. */
  hardeningHashLength: 32,
  /** How long a pairing code accepts a request. Enforced by the caller. */
  lifetimeMs: 10 * 60 * 1000,
} as const;

export interface PairingCode {
  /** The 80 bytes `network_id || contract_id || nonce`. */
  readonly bytes: Uint8Array;
  readonly networkId: Uint8Array;
  readonly contractId: Uint8Array;
  readonly nonce: Uint8Array;
  readonly text: string;
}

function pairingFromBytes(bytes: Uint8Array): PairingCode {
  return {
    bytes: bytes.slice(),
    networkId: bytes.slice(0, 32),
    contractId: bytes.slice(32, 64),
    nonce: bytes.slice(64, 80),
    text: PAIRING.codePrefix + base64urlnopad.encode(bytes),
  };
}

/** A new pairing code for the account. `nonce` defaults to 16 bytes from `crypto.getRandomValues`. */
export function makePairingCode(params: {
  readonly networkPassphrase: string;
  readonly contractId: Uint8Array;
  readonly nonce?: Uint8Array;
}): PairingCode {
  assertLength(params.contractId, CONTRACT_ID_LENGTH, 'contract id');
  const nonce = params.nonce ?? secureRandomBytes(PAIRING.nonceLength);
  assertLength(nonce, PAIRING.nonceLength, 'pairing nonce');
  return pairingFromBytes(concatBytes(networkId(params.networkPassphrase), params.contractId, nonce));
}

function fromText(text: string, prefix: string, what: string): Uint8Array {
  if (typeof text !== 'string' || !text.startsWith(prefix)) {
    throw new ManateeError('invalid-field', `${what} must start with ${prefix}`);
  }
  try {
    return base64urlnopad.decode(text.slice(prefix.length));
  } catch {
    throw new ManateeError('invalid-field', `${what} is not unpadded base64url`);
  }
}

/** Parses a pairing code text. Throws on any other prefix or length. */
export function parsePairingCode(text: string): PairingCode {
  const bytes = fromText(text, PAIRING.codePrefix, 'pairing code');
  assertLength(bytes, PAIRING.length, 'pairing code');
  return pairingFromBytes(bytes);
}

/** Whether a pairing code is for this network (a new device refuses one for another). */
export function pairingIsForNetwork(pairing: PairingCode, networkPassphrase: string): boolean {
  return equalBytes(pairing.networkId, networkId(networkPassphrase));
}

/**
 * The passkey a request asks to add. A P-256 one always comes with the
 * SHA-256 of its hardening key (section 3), and is added with post-quantum
 * protection on; an ML-DSA one has none.
 */
export type NewPasskey = {
  /** The fee key derived from this passkey's PRF output and the account (section 3). */
  readonly feePublicKey: Uint8Array;
  readonly credentialId: Uint8Array;
} & (
  | {
      readonly publicKey: Extract<PasskeyPublicKey, { readonly algorithm: 'P-256' }>;
      /** `mlDsaPublicKeyHash` of the hardening key: what its signer's `key_data` starts with. */
      readonly hardeningKeyHash: Uint8Array;
    }
  | { readonly publicKey: Extract<PasskeyPublicKey, { readonly algorithm: MlDsaParam }>; readonly hardeningKeyHash?: undefined }
);

const algorithmByte = (algorithm: PasskeyAlgorithm): number =>
  algorithm === 'P-256' ? PAIRING.p256Algorithm : ML_DSA_PARAM_BYTE[algorithm];

/** `alg || public_key || hardening_hash || fee_pk`, checked: a P-256 key with a 32-byte hash, an ML-DSA key without one. */
function keyField(passkey: NewPasskey): Uint8Array {
  const key = passkey.publicKey;
  const hash: unknown = passkey.hardeningKeyHash;
  if (key.algorithm === 'P-256') {
    if (!(hash instanceof Uint8Array) || hash.length !== PAIRING.hardeningHashLength) {
      throw new ManateeError('invalid-length', 'a P-256 passkey comes with the 32-byte hash of its hardening key');
    }
  } else if (hash !== undefined) {
    throw new ManateeError('invalid-field', 'an ML-DSA passkey is post-quantum already: it has no hardening key');
  }
  return concatBytes(
    new Uint8Array([algorithmByte(key.algorithm)]),
    key.bytes,
    passkey.hardeningKeyHash ?? new Uint8Array(),
    passkey.feePublicKey,
  );
}

/** The WebAuthn challenge of the new passkey's assertion. */
export function addRequestChallenge(pairing: PairingCode, passkey: NewPasskey): Uint8Array {
  return sha256(concatBytes(ascii(PAIRING.challengeDomain), pairing.bytes, keyField(passkey), passkey.credentialId));
}

export type AddRequest = NewPasskey & {
  readonly authenticatorData: Uint8Array;
  readonly clientDataJSON: Uint8Array;
  /** As carried: `r || s` (64 bytes) for P-256, the raw ML-DSA signature for ML-DSA. */
  readonly signature: Uint8Array;
};

const credentialIdMax = (key: PasskeyPublicKey): number =>
  key.algorithm === 'P-256' ? KEY_DATA.credentialIdMaxLength : KEY_DATA.mlDsaPasskeyCredentialIdMaxLength;

const signatureLength = (key: PasskeyPublicKey): number => (key.algorithm === 'P-256' ? 64 : ML_DSA_SIZES[key.algorithm].signature);

function u16(n: number, what: string): Uint8Array {
  if (n > 0xffff) throw new ManateeError('invalid-length', `${what} longer than 65535 bytes`);
  return new Uint8Array([n >>> 8, n & 0xff]);
}

/**
 * Encodes a request. The signature must already be as carried: `r || s` with
 * a low `s` for P-256, the raw signature of its parameter set's length for
 * ML-DSA.
 */
export function encodeAddRequest(r: AddRequest): Uint8Array {
  const max = credentialIdMax(r.publicKey);
  if (r.credentialId.length < 1 || r.credentialId.length > max) {
    throw new ManateeError('invalid-length', `credential id must be 1..${max} bytes`);
  }
  const sigLength = signatureLength(r.publicKey);
  if (r.signature.length !== sigLength) {
    throw new ManateeError('invalid-length', `an ${r.publicKey.algorithm} signature is ${sigLength} bytes`);
  }
  return concatBytes(
    new Uint8Array([PAIRING.requestVersion]),
    keyField(r),
    new Uint8Array([r.credentialId.length]),
    r.credentialId,
    u16(r.authenticatorData.length, 'authenticator data'),
    r.authenticatorData,
    u16(r.clientDataJSON.length, 'client data'),
    r.clientDataJSON,
    r.signature,
  );
}

/**
 * The add request the new device shows, from its new passkey and one
 * assertion over `addRequestChallenge(…)`. For P-256 the browser's DER
 * signature is converted to `r || s` with a low `s`; for ML-DSA the raw
 * signature is checked here first.
 */
export function buildAddRequest(passkey: NewPasskey, assertion: WebAuthnAssertion): string {
  const key = passkeyPublicKey(passkey.publicKey.algorithm, passkey.publicKey.bytes);
  if (!isEd25519PublicKey(passkey.feePublicKey)) {
    throw new ManateeError('invalid-public-key', 'fee key is not an Ed25519 public key');
  }
  const max = credentialIdMax(key);
  if (passkey.credentialId.length < 1 || passkey.credentialId.length > max) {
    throw new ManateeError('invalid-length', `credential id must be 1..${max} bytes`);
  }
  if (assertion.clientDataJSON.length > WEBAUTHN_LIMITS.maxClientData || assertion.authenticatorData.length < WEBAUTHN_LIMITS.minAuthenticatorData) {
    throw new ManateeError('invalid-length', 'the assertion is outside the WebAuthn limits');
  }
  let signature: Uint8Array;
  if (key.algorithm === 'P-256') {
    signature = derSignatureToCompact(assertion.signature);
  } else {
    if (!verifyMlDsaPasskeySignature(key.algorithm, key.bytes, assertion.authenticatorData, assertion.clientDataJSON, assertion.signature)) {
      throw new ManateeError('invalid-signature', 'the assertion was not made by this ML-DSA passkey');
    }
    signature = assertion.signature;
  }
  const request = encodeAddRequest({ ...passkey, authenticatorData: assertion.authenticatorData, clientDataJSON: assertion.clientDataJSON, signature });
  return PAIRING.requestPrefix + base64urlnopad.encode(request);
}

/** Whether 32 bytes are a usable Ed25519 public key: a canonical point (RFC 8032), not of small order. */
export function isEd25519PublicKey(bytes: Uint8Array): boolean {
  return isStrictEd25519Point(bytes);
}

/** Problems that stop decoding (check 1); then the problems of checks 2 to 5 (`high-s` for P-256 only). */
export type AddRequestProblem =
  | 'format'
  | 'version'
  | 'truncated'
  | 'trailing-bytes'
  | 'credential-id-length'
  /** An `alg` that is neither P-256 nor ML-DSA-44, 65 or 87. */
  | 'algorithm'
  | 'public-key'
  | 'fee-key'
  | AssertionProblem
  | 'high-s'
  | 'signature';

type Decoded =
  | { readonly ok: true; readonly request: AddRequest }
  | { readonly ok: false; readonly problem: AddRequestProblem };

const ALGORITHMS: readonly PasskeyAlgorithm[] = ['P-256', 'ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'];

function decodeRequest(text: string): Decoded {
  let bytes: Uint8Array;
  try {
    bytes = fromText(text, PAIRING.requestPrefix, 'add request');
  } catch {
    return { ok: false, problem: 'format' };
  }
  let pos = 0;
  const take = (n: number): Uint8Array | null => {
    if (pos + n > bytes.length) return null;
    const out = bytes.slice(pos, pos + n);
    pos += n;
    return out;
  };
  const head = take(2);
  if (head === null) return { ok: false, problem: 'truncated' };
  if (head[0] !== PAIRING.requestVersion) return { ok: false, problem: 'version' };
  const algorithm = ALGORITHMS.find((a) => algorithmByte(a) === head[1]);
  if (algorithm === undefined) return { ok: false, problem: 'algorithm' };
  const p256 = algorithm === 'P-256';
  const keyBytes = take(p256 ? 65 : ML_DSA_SIZES[algorithm].publicKey);
  const hardeningKeyHash = take(p256 ? PAIRING.hardeningHashLength : 0);
  const feePublicKey = take(32);
  const idLen = take(1);
  if (keyBytes === null || hardeningKeyHash === null || feePublicKey === null || idLen === null)
    return { ok: false, problem: 'truncated' };
  const credentialId = take(idLen[0] ?? 0);
  const adLen = take(2);
  if (credentialId === null || adLen === null) return { ok: false, problem: 'truncated' };
  const authenticatorData = take(((adLen[0] ?? 0) << 8) | (adLen[1] ?? 0));
  const cdLen = take(2);
  if (authenticatorData === null || cdLen === null) return { ok: false, problem: 'truncated' };
  const clientDataJSON = take(((cdLen[0] ?? 0) << 8) | (cdLen[1] ?? 0));
  const signature = clientDataJSON === null ? null : take(p256 ? 64 : ML_DSA_SIZES[algorithm].signature);
  if (clientDataJSON === null || signature === null) return { ok: false, problem: 'truncated' };
  if (pos !== bytes.length) return { ok: false, problem: 'trailing-bytes' };
  const max = p256 ? KEY_DATA.credentialIdMaxLength : KEY_DATA.mlDsaPasskeyCredentialIdMaxLength;
  if (credentialId.length < 1 || credentialId.length > max) {
    return { ok: false, problem: 'credential-id-length' };
  }
  let publicKey: PasskeyPublicKey;
  try {
    publicKey = passkeyPublicKey(algorithm, keyBytes);
  } catch {
    return { ok: false, problem: 'public-key' };
  }
  if (!isEd25519PublicKey(feePublicKey)) return { ok: false, problem: 'fee-key' };
  const rest = { feePublicKey, credentialId, authenticatorData, clientDataJSON, signature };
  return {
    ok: true,
    request: publicKey.algorithm === 'P-256' ? { publicKey, hardeningKeyHash, ...rest } : { publicKey, ...rest },
  };
}

/** Decodes an add request (check 1 only). Throws with the problem as the message. */
export function parseAddRequest(text: string): AddRequest {
  const d = decodeRequest(text);
  if (!d.ok) throw new ManateeError('invalid-field', `add request: ${d.problem}`);
  return d.request;
}

export type AddRequestCheck =
  | { readonly ok: true; readonly passkey: NewPasskey }
  | { readonly ok: false; readonly problems: readonly AddRequestProblem[] };

/**
 * Runs every check of section 14 against the pairing code this device shows,
 * the wallet's origin for the network and its RP ID. Never throws for a bad
 * request: a request that does not decode reports that one problem; one that
 * decodes reports every failed check of 2 to 5.
 */
export function verifyAddRequest(params: {
  readonly request: string;
  readonly pairing: PairingCode;
  readonly origin: string;
  readonly rpId: string;
}): AddRequestCheck {
  const d = decodeRequest(params.request);
  if (!d.ok) return { ok: false, problems: [d.problem] };
  const r = d.request;
  const base = { feePublicKey: r.feePublicKey, credentialId: r.credentialId };
  const passkey: NewPasskey = r.hardeningKeyHash === undefined ? { ...base, publicKey: r.publicKey } : { ...base, publicKey: r.publicKey, hardeningKeyHash: r.hardeningKeyHash };

  const problems: AddRequestProblem[] = [
    ...checkAssertion({
      authenticatorData: r.authenticatorData,
      clientDataJSON: r.clientDataJSON,
      challenge: addRequestChallenge(params.pairing, passkey),
      origin: params.origin,
      rpId: params.rpId,
      type: 'webauthn.get',
    }).problems,
  ];
  const key = r.publicKey;
  if (key.algorithm === 'P-256') {
    const s = BigInt('0x' + Array.from(r.signature.subarray(32), (b) => b.toString(16).padStart(2, '0')).join(''));
    if (s > P256_ORDER >> 1n) problems.push('high-s');
    if (!verifyPasskeySignature(key.bytes, r.authenticatorData, r.clientDataJSON, r.signature)) problems.push('signature');
  } else if (!verifyMlDsaPasskeySignature(key.algorithm, key.bytes, r.authenticatorData, r.clientDataJSON, r.signature)) {
    problems.push('signature');
  }
  return problems.length === 0 ? { ok: true, passkey } : { ok: false, problems };
}
