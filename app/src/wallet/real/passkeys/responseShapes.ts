// What a WebAuthn response may look like when a password manager's extension
// (1Password, for example) stands in for navigator.credentials and builds the
// objects itself: buffers from another realm, typed arrays, base64url text
// (the toJSON() form), responses without getPublicKey(). Everything here
// reads bytes out of such values without trusting their prototype.

import { fromBase64Url } from '../../../lib/base64url';

/**
 * The bytes of an ArrayBuffer (from any realm), any view on one, base64url
 * text, a plain array of byte values (1Password hands the PRF result back as
 * one), or the JSON form of a typed array ({"0": …, "1": …}); null otherwise.
 */
export function bytesOf(value: unknown): Uint8Array | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return fromBase64Url(value);
  if (Array.isArray(value)) return byteValues(value);
  if (ArrayBuffer.isView(value)) {
    try {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
    } catch {
      // A view on a detached buffer.
      return null;
    }
  }
  const tag = Object.prototype.toString.call(value);
  if (tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]') {
    try {
      return new Uint8Array(value as ArrayBuffer).slice();
    } catch {
      return null;
    }
  }
  if (tag === '[object Object]') return indexedBytes(value as object);
  return null;
}

function isByte(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 255;
}

function byteValues(values: readonly unknown[]): Uint8Array | null {
  return values.every(isByte) ? Uint8Array.from(values) : null;
}

/** {"0": 12, "1": 255, …}: what JSON.stringify makes of a Uint8Array. */
function indexedBytes(value: object): Uint8Array | null {
  const keys = Object.keys(value);
  if (keys.length === 0 || !keys.every((k, i) => k === String(i))) return null;
  return byteValues(keys.map((k) => (value as Record<string, unknown>)[k]));
}

/** The PRF output: exactly 32 bytes, or 43 characters of base64url. */
export function prfBytesOf(value: unknown): Uint8Array | null {
  if (typeof value === 'string' && value.length !== 43) return null;
  const bytes = bytesOf(value);
  return bytes !== null && bytes.length === 32 ? bytes : null;
}

/** For the development diagnostic: what a value is, never its content. */
export function shapeOf(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return `string(${value.length})`;
  if (typeof value !== 'object') return typeof value;
  const tag = Object.prototype.toString.call(value).slice(8, -1);
  const length = ArrayBuffer.isView(value)
    ? value.byteLength
    : tag === 'ArrayBuffer'
      ? (value as ArrayBuffer).byteLength
      : Array.isArray(value)
        ? value.length
        : null;
  return length === null ? tag : `${tag}(${length})`;
}

// ---------- A small CBOR reader, for COSE keys and attestation objects only ----------

type Cbor = number | Uint8Array | string | boolean | null | Cbor[] | Map<Cbor, Cbor>;

class CborError extends Error {}

/** Reads one CBOR item (RFC 8949) of the kinds WebAuthn uses; throws on anything else. */
function readCbor(b: Uint8Array, start: number, depth = 0): [Cbor, number] {
  if (depth > 8) throw new CborError('too deep');
  const head = b[start];
  if (head === undefined) throw new CborError('truncated');
  const major = head >> 5;
  const info = head & 31;
  let at = start + 1;
  let n: number;
  if (info < 24) n = info;
  else if (info === 24) n = need(b, at, 1)[0] ?? 0;
  else if (info === 25) n = (need(b, at, 2)[0] ?? 0) * 256 + (b[at + 1] ?? 0);
  else if (info === 26) n = new DataView(b.buffer, b.byteOffset + at, need(b, at, 4).length).getUint32(0);
  else throw new CborError(`unsupported length ${info}`);
  at += info < 24 ? 0 : info === 24 ? 1 : info === 25 ? 2 : 4;
  switch (major) {
    case 0:
      return [n, at];
    case 1:
      return [-1 - n, at];
    case 2:
      return [need(b, at, n).slice(), at + n];
    case 3:
      return [new TextDecoder('utf-8', { fatal: true }).decode(need(b, at, n)), at + n];
    case 4: {
      const items: Cbor[] = [];
      for (let i = 0; i < n; i += 1) {
        const [item, next] = readCbor(b, at, depth + 1);
        items.push(item);
        at = next;
      }
      return [items, at];
    }
    case 5: {
      const map = new Map<Cbor, Cbor>();
      for (let i = 0; i < n; i += 1) {
        const [key, afterKey] = readCbor(b, at, depth + 1);
        const [value, next] = readCbor(b, afterKey, depth + 1);
        // A key given twice is not a key: which one counts would be anyone's guess.
        if (map.has(key)) throw new CborError('duplicate map key');
        map.set(key, value);
        at = next;
      }
      return [map, at];
    }
    case 7:
      if (info === 20) return [false, at];
      if (info === 21) return [true, at];
      if (info === 22) return [null, at];
      throw new CborError(`unsupported simple value ${info}`);
    default:
      throw new CborError(`unsupported major type ${major}`);
  }
}

function need(b: Uint8Array, at: number, length: number): Uint8Array {
  if (at + length > b.length) throw new CborError('truncated');
  return b.subarray(at, at + length);
}

/** The authenticator data inside an attestation object ({ fmt, attStmt, authData }). */
export function authDataOfAttestation(attestationObject: Uint8Array | null): Uint8Array | null {
  if (!attestationObject || attestationObject.length === 0) return null;
  try {
    const [object] = readCbor(attestationObject, 0);
    const authData = object instanceof Map ? object.get('authData') : null;
    return authData instanceof Uint8Array ? authData : null;
  } catch {
    return null;
  }
}

/**
 * A credential public key: its algorithm, and the key when it is one the
 * wallet uses: for ES256 (-7) the uncompressed P-256 point; for ML-DSA
 * (RFC 9964: kty AKP 7, alg -48, -49 or -50) the raw public key `pub`, of
 * exactly its length. Otherwise `point` is null.
 */
export type CoseKey = { alg: number; point: Uint8Array | null };

/** ML-DSA public key lengths by COSE algorithm (FIPS 204). */
export const ML_DSA_PUBLIC_KEY_LENGTH: Readonly<Record<number, number>> = { [-48]: 1312, [-49]: 1952, [-50]: 2592 };

/**
 * The credential public key in authenticator data with attested credential
 * data: after the 37-byte header, the AAGUID (16), the credential ID's length
 * (2) and the ID, then a COSE key. Returns its algorithm, and for ES256 the
 * uncompressed P-256 point (kty 2, crv 1, x and y of 32 bytes); null when the
 * data holds no such key.
 */
/** The credential id in the attested credential data of authenticator data; null when there is none. */
export function credentialIdOfAuthData(authData: Uint8Array): Uint8Array | null {
  const flags = authData[32];
  if (flags === undefined || (flags & 0x40) === 0 || authData.length < 55) return null;
  const idLength = ((authData[53] ?? 0) << 8) | (authData[54] ?? 0);
  if (55 + idLength > authData.length) return null;
  return authData.slice(55, 55 + idLength);
}

export function coseKeyOfAuthData(authData: Uint8Array): CoseKey | null {
  const flags = authData[32];
  if (flags === undefined || (flags & 0x40) === 0 || authData.length < 55) return null;
  const idLength = ((authData[53] ?? 0) << 8) | (authData[54] ?? 0);
  const keyAt = 55 + idLength;
  if (keyAt >= authData.length) return null;
  try {
    const [key] = readCbor(authData, keyAt);
    if (!(key instanceof Map)) return null;
    const alg = key.get(3);
    if (typeof alg !== 'number') return null;
    const mlDsaLength = ML_DSA_PUBLIC_KEY_LENGTH[alg];
    if (mlDsaLength !== undefined) {
      // AKP: kty 7 and the raw public key (label -1), nothing else that matters.
      const pub = key.get(-1);
      return key.get(1) === 7 && pub instanceof Uint8Array && pub.length === mlDsaLength ? { alg, point: pub } : { alg, point: null };
    }
    if (alg !== -7) return { alg, point: null };
    const x = key.get(-2);
    const y = key.get(-3);
    if (key.get(1) !== 2 || key.get(-1) !== 1 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) {
      return { alg, point: null };
    }
    const point = new Uint8Array(65);
    point[0] = 4;
    point.set(x, 1);
    point.set(y, 33);
    return { alg, point };
  } catch {
    return null;
  }
}
