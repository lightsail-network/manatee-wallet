/**
 * A passkey's own public key, with its algorithm (sections 5 and 10).
 *
 * - P-256 (COSE -7): the 65-byte uncompressed SEC1 point.
 * - ML-DSA-44, 65 or 87 (COSE -48, -49, -50, RFC 9964): the raw public key,
 *   1312, 1952 or 2592 bytes, as the COSE key's `pub` (label -1) holds it.
 *
 * Where it comes from: the COSE key in the attested credential data of a new
 * passkey (`passkeyFromAuthenticatorData`, `passkeyPublicKeyFromCose`), or
 * the SubjectPublicKeyInfo the browser's `getPublicKey()` returns
 * (`passkeyPublicKeyFromSpki`). Both are read strictly.
 */
import { p256 } from '@noble/curves/nist.js';
import { utf8 } from '@scure/base';
import { concatBytes, equalBytes } from './bytes.ts';
import { ML_DSA_SIZES, type MlDsaParam } from './constants.ts';
import { ManateeError } from './errors.ts';

export type PasskeyAlgorithm = 'P-256' | MlDsaParam;

export type PasskeyPublicKey =
  | { readonly algorithm: 'P-256'; readonly bytes: Uint8Array }
  | { readonly algorithm: MlDsaParam; readonly bytes: Uint8Array };

/** The COSE algorithm identifier of each passkey algorithm. */
export const COSE_ALGORITHM: Readonly<Record<PasskeyAlgorithm, number>> = {
  'P-256': -7,
  'ML-DSA-44': -48,
  'ML-DSA-65': -49,
  'ML-DSA-87': -50,
};

/**
 * `pubKeyCredParams` lists. The wallet asks for `p256Only` on every network.
 * `withMlDsa` (ML-DSA-87 first, P-256 last) is for tests and a future opt-in,
 * and only where the network has the ML-DSA passkey verifier and the key registry.
 */
export const PASSKEY_ALGORITHMS_OFFERED = {
  withMlDsa: [-50, -49, -48, -7],
  p256Only: [-7],
} as const;

/** The passkey algorithm of a COSE algorithm identifier, or null for one the wallet does not use. */
export function passkeyAlgorithmOfCose(coseAlgorithm: number): PasskeyAlgorithm | null {
  const found = (Object.keys(COSE_ALGORITHM) as PasskeyAlgorithm[]).find((a) => COSE_ALGORITHM[a] === coseAlgorithm);
  return found ?? null;
}

export function isMlDsaPasskeyKey(key: PasskeyPublicKey): key is Extract<PasskeyPublicKey, { algorithm: MlDsaParam }> {
  return key.algorithm !== 'P-256';
}

const fail = (message: string): never => {
  throw new ManateeError('invalid-public-key', message);
};

/**
 * A passkey public key, checked: a P-256 point on the curve (uncompressed),
 * or an ML-DSA key of exactly its parameter set's length. Copies the bytes.
 */
export function passkeyPublicKey(algorithm: PasskeyAlgorithm, bytes: Uint8Array): PasskeyPublicKey {
  if (!(bytes instanceof Uint8Array)) fail('a public key must be a Uint8Array');
  if (algorithm === 'P-256') {
    if (bytes.length !== 65) throw new ManateeError('invalid-length', `a P-256 passkey key is 65 bytes, got ${bytes.length}`);
    if (bytes[0] !== 0x04) fail('a P-256 passkey key is an uncompressed point (0x04…)');
    try {
      p256.Point.fromBytes(bytes).assertValidity();
    } catch {
      fail('the P-256 passkey key is not a point on the curve');
    }
    return { algorithm, bytes: bytes.slice() };
  }
  const size = ML_DSA_SIZES[algorithm]?.publicKey;
  if (size === undefined) fail(`unknown passkey algorithm ${String(algorithm)}`);
  if (bytes.length !== size) throw new ManateeError('invalid-length', `an ${algorithm} public key is ${size} bytes, got ${bytes.length}`);
  return { algorithm, bytes: bytes.slice() };
}

// ------------------------------------------------------------------ CBOR (COSE keys only)

type Cbor = bigint | Uint8Array | string | Cbor[] | CborMap | CborOther;
interface CborMap {
  readonly map: readonly (readonly [Cbor, Cbor])[];
}
/** A tag, a simple value (false, true, null…) or a float: read in extensions only, never in a COSE key. */
interface CborOther {
  readonly other: true;
}

const MAX_DEPTH = 4;

/**
 * Reads one CBOR item of the kinds a COSE key uses: integers, byte and text
 * strings, arrays, maps. Definite lengths only. With `extensions`, tags and
 * simple values or floats too (major types 6 and 7), as authenticator
 * extensions carry (`hmac-secret: true`).
 */
function readCbor(bytes: Uint8Array, start: number, depth = 0, extensions = false): { value: Cbor; end: number } {
  let pos = start;
  const byte = (): number => {
    const b = bytes[pos++];
    if (b === undefined) fail('COSE key: CBOR truncated');
    return b as number;
  };
  const argument = (info: number): bigint => {
    if (info < 24) return BigInt(info);
    const n = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : fail('COSE key: indefinite or reserved CBOR length');
    let v = 0n;
    for (let i = 0; i < (n as number); i++) v = (v << 8n) | BigInt(byte());
    return v;
  };
  const length = (info: number): number => {
    const v = argument(info);
    if (v > BigInt(bytes.length - pos)) fail('COSE key: CBOR length past the end');
    return Number(v);
  };
  if (depth > MAX_DEPTH) fail('COSE key: CBOR nested too deeply');
  const head = byte();
  const major = head >> 5;
  const info = head & 0x1f;
  switch (major) {
    case 0:
      return { value: argument(info), end: pos };
    case 1:
      return { value: -1n - argument(info), end: pos };
    case 2: {
      const n = length(info);
      return { value: bytes.slice(pos, pos + n), end: pos + n };
    }
    case 3: {
      const n = length(info);
      const raw = bytes.subarray(pos, pos + n);
      let text = '';
      try {
        text = utf8.encode(raw);
      } catch {
        fail('COSE key: text that is not UTF-8');
      }
      // A decoder that replaces invalid UTF-8 instead of throwing: it no longer round-trips.
      if (!equalBytes(utf8.decode(text), raw)) fail('COSE key: text that is not UTF-8');
      return { value: text, end: pos + n };
    }
    case 4: {
      const n = length(info);
      const items: Cbor[] = [];
      for (let i = 0; i < n; i++) {
        const r = readCbor(bytes, pos, depth + 1, extensions);
        items.push(r.value);
        pos = r.end;
      }
      return { value: items, end: pos };
    }
    case 5: {
      const n = length(info);
      const map: [Cbor, Cbor][] = [];
      for (let i = 0; i < n; i++) {
        const k = readCbor(bytes, pos, depth + 1, extensions);
        const v = readCbor(bytes, k.end, depth + 1, extensions);
        map.push([k.value, v.value]);
        pos = v.end;
      }
      return { value: { map }, end: pos };
    }
    case 6: {
      if (!extensions) break;
      argument(info);
      const tagged = readCbor(bytes, pos, depth + 1, extensions);
      return { value: { other: true }, end: tagged.end };
    }
    case 7: {
      if (!extensions) break;
      // Simple values 0..23 in the head, one more byte for 24, floats of 2, 4 or 8 bytes; 31 (break) is indefinite.
      const n = info < 24 ? 0 : info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : fail('COSE key: indefinite or reserved CBOR value');
      if ((n as number) > bytes.length - pos) fail('COSE key: CBOR truncated');
      return { value: { other: true }, end: pos + (n as number) };
    }
  }
  return fail(`COSE key: CBOR major type ${major} is not used in a COSE key`);
}

function sameLabel(a: Cbor, b: Cbor): boolean {
  if (typeof a === 'bigint' || typeof a === 'string') return a === b;
  return false;
}

/**
 * The COSE key's labels: integers or text, each once. Private-key labels
 * (EC2 `d` -4, AKP `priv` -2) are refused by the caller.
 */
function coseLabels(value: Cbor): Map<bigint | string, Cbor> {
  if (typeof value !== 'object' || value instanceof Uint8Array || Array.isArray(value)) fail('COSE key: not a map');
  const out = new Map<bigint | string, Cbor>();
  const entries = (value as CborMap).map;
  entries.forEach(([k], i) => {
    if (typeof k !== 'bigint' && typeof k !== 'string') fail('COSE key: a label that is neither an integer nor text');
    if (entries.slice(0, i).some(([j]) => sameLabel(j, k))) fail('COSE key: a label appears twice');
    out.set(k as bigint | string, entries[i]![1]);
  });
  return out;
}

const int = (v: Cbor | undefined, what: string): bigint => (typeof v === 'bigint' ? v : fail(`COSE key: ${what} is not an integer`));
const bstr = (v: Cbor | undefined, what: string): Uint8Array => (v instanceof Uint8Array ? v : fail(`COSE key: ${what} is not a byte string`));

/** COSE key types (RFC 9053, RFC 9964). */
const KTY = { EC2: 2n, AKP: 7n } as const;

/**
 * A passkey public key from its COSE_Key (CBOR), strictly: EC2 on P-256 with
 * alg -7, or AKP (kty 7) with alg -48, -49 or -50 and `pub` (-1) of exactly
 * that parameter set's length. Refuses a repeated label, a private key in
 * the map, and trailing bytes.
 */
export function passkeyPublicKeyFromCose(cose: Uint8Array): PasskeyPublicKey {
  const { value, end } = readCbor(cose, 0);
  if (end !== cose.length) fail('COSE key: trailing bytes');
  return fromCoseLabels(coseLabels(value));
}

function fromCoseLabels(labels: Map<bigint | string, Cbor>): PasskeyPublicKey {
  const kty = int(labels.get(1n), 'kty');
  const alg = int(labels.get(3n), 'alg');
  const algorithm = passkeyAlgorithmOfCose(Number(alg));
  if (algorithm === null || alg < -1000n) fail(`COSE key: algorithm ${alg} is not one the wallet uses`);
  if (kty === KTY.AKP) {
    if (algorithm === 'P-256') fail('COSE key: an AKP key with an EC2 algorithm');
    if (labels.has(-2n)) fail('COSE key: holds a private key');
    return passkeyPublicKey(algorithm as PasskeyAlgorithm, bstr(labels.get(-1n), 'pub'));
  }
  if (kty === KTY.EC2) {
    if (algorithm !== 'P-256') fail('COSE key: an EC2 key with an ML-DSA algorithm');
    if (labels.has(-4n)) fail('COSE key: holds a private key');
    if (int(labels.get(-1n), 'crv') !== 1n) fail('COSE key: an EC2 curve other than P-256');
    const x = bstr(labels.get(-2n), 'x');
    const y = bstr(labels.get(-3n), 'y');
    if (x.length !== 32 || y.length !== 32) fail('COSE key: P-256 coordinates are 32 bytes each');
    return passkeyPublicKey('P-256', concatBytes(new Uint8Array([0x04]), x, y));
  }
  return fail(`COSE key: key type ${kty} is not one the wallet uses`);
}

/** The flag in authenticator data that says attested credential data follows the counter. */
const FLAG_AT = 0x40;
const FLAG_ED = 0x80;

/**
 * The new passkey from the authenticator data of a registration: its
 * credential id and public key (from the COSE key in the attested credential
 * data). Strict: the AT flag set, lengths within the data, and after the
 * COSE key exactly one CBOR map of extensions when the ED flag is set (tags
 * and simple values such as `hmac-secret: true` allowed there), nothing
 * otherwise.
 */
export function passkeyFromAuthenticatorData(authenticatorData: Uint8Array): {
  readonly credentialId: Uint8Array;
  readonly publicKey: PasskeyPublicKey;
} {
  const ad = authenticatorData;
  if (ad.length < 37 + 16 + 2) fail('authenticator data too short for attested credential data');
  const flags = ad[32] as number;
  if (!(flags & FLAG_AT)) fail('authenticator data has no attested credential data');
  const idLength = ((ad[53] as number) << 8) | (ad[54] as number);
  const idEnd = 55 + idLength;
  if (idLength === 0 || idEnd > ad.length) fail('authenticator data: bad credential id length');
  const credentialId = ad.slice(55, idEnd);
  const { value, end } = readCbor(ad, idEnd);
  // The ED flag says whether extensions follow the key: then they must be there, one CBOR map, and nothing after.
  if (!(flags & FLAG_ED)) {
    if (end !== ad.length) fail('authenticator data: bytes after the COSE key');
  } else {
    if (end === ad.length) fail('authenticator data: the ED flag is set but no extensions follow');
    const ext = readCbor(ad, end, 0, true);
    const v = ext.value;
    const isMap = typeof v === 'object' && !(v instanceof Uint8Array) && !Array.isArray(v) && 'map' in v;
    if (!isMap) fail('authenticator data: the extensions are not a map');
    if (ext.end !== ad.length) fail('authenticator data: bytes after the extensions');
  }
  return { credentialId, publicKey: fromCoseLabels(coseLabels(value)) };
}

// ------------------------------------------------------------------ SubjectPublicKeyInfo

const P256_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d,
  0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);

/** id-ml-dsa-44/65/87: 2.16.840.1.101.3.4.3.17, .18, .19 (RFC 9881). */
const ML_DSA_OID_LAST: Readonly<Record<MlDsaParam, number>> = { 'ML-DSA-44': 0x11, 'ML-DSA-65': 0x12, 'ML-DSA-87': 0x13 };

/** The 22 bytes before an ML-DSA public key in its SubjectPublicKeyInfo. */
function mlDsaSpkiPrefix(param: MlDsaParam): Uint8Array {
  const n = ML_DSA_SIZES[param].publicKey;
  const bitString = n + 1;
  const total = 13 + 4 + bitString;
  return Uint8Array.from([
    0x30, 0x82, total >> 8, total & 0xff,
    0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, ML_DSA_OID_LAST[param],
    0x03, 0x82, bitString >> 8, bitString & 0xff, 0x00,
  ]);
}

/** The SubjectPublicKeyInfo of a passkey public key (as `getPublicKey()` returns it). */
export function passkeyPublicKeySpki(key: PasskeyPublicKey): Uint8Array {
  const prefix = key.algorithm === 'P-256' ? P256_SPKI_PREFIX : mlDsaSpkiPrefix(key.algorithm);
  return concatBytes(prefix, key.bytes);
}

/**
 * A passkey public key from the SubjectPublicKeyInfo `getPublicKey()`
 * returns, for the COSE algorithm `getPublicKeyAlgorithm()` returns. Exactly
 * the DER the algorithm has; anything else is refused.
 */
export function passkeyPublicKeyFromSpki(spki: Uint8Array, coseAlgorithm: number): PasskeyPublicKey {
  const algorithm = passkeyAlgorithmOfCose(coseAlgorithm);
  if (algorithm === null) return fail(`COSE algorithm ${coseAlgorithm} is not one the wallet uses`);
  const prefix = algorithm === 'P-256' ? P256_SPKI_PREFIX : mlDsaSpkiPrefix(algorithm);
  const size = algorithm === 'P-256' ? 65 : ML_DSA_SIZES[algorithm].publicKey;
  if (spki.length !== prefix.length + size || !equalBytes(spki.subarray(0, prefix.length), prefix)) {
    fail(`not the SubjectPublicKeyInfo of an ${algorithm} key`);
  }
  return passkeyPublicKey(algorithm, spki.slice(prefix.length));
}
