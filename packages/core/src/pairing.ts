/**
 * Section 14: adding a passkey from another device.
 *
 * Two layouts of the add request: version 1 for a P-256 passkey (unchanged),
 * version 2 for an ML-DSA passkey, which carries its parameter set and its
 * raw key (about 10,000 characters with ML-DSA-87: copy and paste only).
 *
 *   pairing   = network_id(32) || contract_id(32) || nonce(16)
 *   text      = "MANATEE-PAIR-1." || base64url(pairing)
 *
 *   challenge = SHA-256("manatee-wallet/add-request/v1" || pairing || public_key(65) || fee_pk(32) || credential_id)
 *   request   = 0x01 || public_key(65) || fee_pk(32) || len(1) || credential_id
 *               || len(2) || authenticator_data || len(2) || client_data || signature(64)
 *   text      = "MANATEE-ADD-1." || base64url(request)
 *
 *   challenge = SHA-256("manatee-wallet/add-request/v2" || pairing || param(1) || public_key || fee_pk(32) || credential_id)
 *   request   = 0x02 || param(1) || public_key || fee_pk(32) || len(1) || credential_id
 *               || len(2) || authenticator_data || len(2) || client_data || signature
 *   text      = "MANATEE-ADD-2." || base64url(request)
 *
 * `param` is the byte of section 5 (0x2C, 0x41, 0x57); the key and the
 * signature have that parameter set's lengths. The signed-in device keeps the pairing code and its 10-minute, one-request
 * lifetime; this module only makes, parses and checks the texts.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlnopad } from '@scure/base';
import { ascii, concatBytes, equalBytes, secureRandomBytes } from './bytes.ts';
import { CONTRACT_ID_LENGTH, KEY_DATA, ML_DSA_PARAM_BYTE, ML_DSA_SIZES, type MlDsaParam } from './constants.ts';
import { type PasskeyPublicKey, passkeyPublicKey } from './passkey-key.ts';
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
  /** Version 2: an ML-DSA passkey. */
  requestPrefixMlDsa: 'MANATEE-ADD-2.',
  challengeDomainMlDsa: 'manatee-wallet/add-request/v2',
  requestVersionMlDsa: 0x02,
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

export interface NewPasskey {
  /** The passkey's own key: P-256 (65 bytes, version 1) or ML-DSA (the raw key, version 2). */
  readonly publicKey: PasskeyPublicKey;
  /** The fee key derived from this passkey's PRF output and the account (section 3). */
  readonly feePublicKey: Uint8Array;
  readonly credentialId: Uint8Array;
}

/** The WebAuthn challenge of the new passkey's assertion: version 1 for P-256, version 2 (with the parameter set) for ML-DSA. */
export function addRequestChallenge(pairing: PairingCode, passkey: NewPasskey): Uint8Array {
  const key = passkey.publicKey;
  if (key.algorithm === 'P-256') {
    return sha256(concatBytes(ascii(PAIRING.challengeDomain), pairing.bytes, key.bytes, passkey.feePublicKey, passkey.credentialId));
  }
  return sha256(
    concatBytes(
      ascii(PAIRING.challengeDomainMlDsa),
      pairing.bytes,
      new Uint8Array([ML_DSA_PARAM_BYTE[key.algorithm]]),
      key.bytes,
      passkey.feePublicKey,
      passkey.credentialId,
    ),
  );
}

export interface AddRequest extends NewPasskey {
  readonly authenticatorData: Uint8Array;
  readonly clientDataJSON: Uint8Array;
  /** As carried: `r || s` (64 bytes) for P-256, the raw ML-DSA signature for ML-DSA. */
  readonly signature: Uint8Array;
}

const credentialIdMax = (key: PasskeyPublicKey): number =>
  key.algorithm === 'P-256' ? KEY_DATA.credentialIdMaxLength : KEY_DATA.mlDsaPasskeyCredentialIdMaxLength;

function u16(n: number, what: string): Uint8Array {
  if (n > 0xffff) throw new ManateeError('invalid-length', `${what} longer than 65535 bytes`);
  return new Uint8Array([n >>> 8, n & 0xff]);
}

/**
 * Encodes a request: version 1 for a P-256 key (`signature` already `r || s`
 * with a low `s`), version 2 for an ML-DSA key (the signature of its
 * parameter set's length).
 */
export function encodeAddRequest(r: AddRequest): Uint8Array {
  const max = credentialIdMax(r.publicKey);
  if (r.credentialId.length < 1 || r.credentialId.length > max) {
    throw new ManateeError('invalid-length', `credential id must be 1..${max} bytes`);
  }
  const key = r.publicKey;
  if (key.algorithm !== 'P-256' && r.signature.length !== ML_DSA_SIZES[key.algorithm].signature) {
    throw new ManateeError('invalid-length', `an ${key.algorithm} signature is ${ML_DSA_SIZES[key.algorithm].signature} bytes`);
  }
  const head =
    key.algorithm === 'P-256'
      ? new Uint8Array([PAIRING.requestVersion])
      : new Uint8Array([PAIRING.requestVersionMlDsa, ML_DSA_PARAM_BYTE[key.algorithm]]);
  return concatBytes(
    head,
    key.bytes,
    r.feePublicKey,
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
 * assertion over `addRequestChallenge(…)`: `MANATEE-ADD-1.…` for P-256 (the
 * browser's DER signature is converted to `r || s` with a low `s`),
 * `MANATEE-ADD-2.…` for ML-DSA (the raw signature, checked here first).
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
  if (key.algorithm === 'P-256') {
    const request = encodeAddRequest({ ...passkey, publicKey: key, ...assertion, signature: derSignatureToCompact(assertion.signature) });
    return PAIRING.requestPrefix + base64urlnopad.encode(request);
  }
  if (!verifyMlDsaPasskeySignature(key.algorithm, key.bytes, assertion.authenticatorData, assertion.clientDataJSON, assertion.signature)) {
    throw new ManateeError('invalid-signature', 'the assertion was not made by this ML-DSA passkey');
  }
  return PAIRING.requestPrefixMlDsa + base64urlnopad.encode(encodeAddRequest({ ...passkey, publicKey: key, ...assertion }));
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
  /** Version 2: a parameter set byte that is not ML-DSA-44, 65 or 87. */
  | 'algorithm'
  | 'public-key'
  | 'fee-key'
  | AssertionProblem
  | 'high-s'
  | 'signature';

type Decoded =
  | { readonly ok: true; readonly request: AddRequest }
  | { readonly ok: false; readonly problem: AddRequestProblem };

function decodeRequest(text: string): Decoded {
  const v2 = typeof text === 'string' && text.startsWith(PAIRING.requestPrefixMlDsa);
  let bytes: Uint8Array;
  try {
    bytes = fromText(text, v2 ? PAIRING.requestPrefixMlDsa : PAIRING.requestPrefix, 'add request');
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
  const version = take(1);
  if (version === null) return { ok: false, problem: 'truncated' };
  if (version[0] !== (v2 ? PAIRING.requestVersionMlDsa : PAIRING.requestVersion)) return { ok: false, problem: 'version' };
  let param: MlDsaParam | null = null;
  if (v2) {
    const p = take(1);
    if (p === null) return { ok: false, problem: 'truncated' };
    param = (Object.keys(ML_DSA_PARAM_BYTE) as MlDsaParam[]).find((k) => ML_DSA_PARAM_BYTE[k] === p[0]) ?? null;
    if (param === null) return { ok: false, problem: 'algorithm' };
  }
  const keyBytes = take(param === null ? 65 : ML_DSA_SIZES[param].publicKey);
  const feePublicKey = take(32);
  const idLen = take(1);
  if (keyBytes === null || feePublicKey === null || idLen === null)
    return { ok: false, problem: 'truncated' };
  const credentialId = take(idLen[0] ?? 0);
  const adLen = take(2);
  if (credentialId === null || adLen === null) return { ok: false, problem: 'truncated' };
  const authenticatorData = take(((adLen[0] ?? 0) << 8) | (adLen[1] ?? 0));
  const cdLen = take(2);
  if (authenticatorData === null || cdLen === null) return { ok: false, problem: 'truncated' };
  const clientDataJSON = take(((cdLen[0] ?? 0) << 8) | (cdLen[1] ?? 0));
  const signature = clientDataJSON === null ? null : take(param === null ? 64 : ML_DSA_SIZES[param].signature);
  if (clientDataJSON === null || signature === null) return { ok: false, problem: 'truncated' };
  if (pos !== bytes.length) return { ok: false, problem: 'trailing-bytes' };
  const max = param === null ? KEY_DATA.credentialIdMaxLength : KEY_DATA.mlDsaPasskeyCredentialIdMaxLength;
  if (credentialId.length < 1 || credentialId.length > max) {
    return { ok: false, problem: 'credential-id-length' };
  }
  let publicKey: PasskeyPublicKey;
  try {
    publicKey = passkeyPublicKey(param ?? 'P-256', keyBytes);
  } catch {
    return { ok: false, problem: 'public-key' };
  }
  if (!isEd25519PublicKey(feePublicKey)) return { ok: false, problem: 'fee-key' };
  return {
    ok: true,
    request: { publicKey, feePublicKey, credentialId, authenticatorData, clientDataJSON, signature },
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
 * decodes reports every failed check of 2 to 4.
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
  const passkey: NewPasskey = {
    publicKey: r.publicKey,
    feePublicKey: r.feePublicKey,
    credentialId: r.credentialId,
  };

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
