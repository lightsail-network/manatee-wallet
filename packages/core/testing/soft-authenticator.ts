/**
 * Software passkeys for tests and test vectors only. Not exported from the
 * package entry, and never to be used with real funds: the private keys are
 * plain byte arrays.
 *
 * They answer like a browser: authenticator data `rpIdHash || flags ||
 * counter(4)`, `clientDataJSON` with the members in the order browsers emit
 * them (`type`, `challenge`, `origin`, `crossOrigin`).
 *
 * - `SoftAuthenticator`: P-256 (COSE -7), a DER signature whose `s` may be in
 *   the upper half. ECDSA is deterministic (RFC 6979).
 * - `SoftMlDsaAuthenticator`: ML-DSA-44, 65 or 87 (COSE -48, -49, -50; RFC
 *   9964), as 1Password makes them: pure ML-DSA with an empty context over
 *   `authenticatorData || SHA-256(clientDataJSON)`, deterministic here. Its
 *   registration gives authenticator data with the COSE AKP key.
 *
 * Both have a PRF (`prf(input)`): HMAC-SHA-256 under a secret of their own,
 * the same value at creation and at every assertion, as the WebAuthn PRF
 * extension gives. Pass `PRF_INPUT` for the wallet's.
 */
import { p256 } from '@noble/curves/nist.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_dsa44, ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { base64urlnopad } from '@scure/base';
import {
  AUTHENTICATOR_FLAGS,
  COSE_ALGORITHM,
  type MlDsaParam,
  type PasskeyPublicKey,
  type WebAuthnAssertion,
  assertionMessage,
  assertionMessageHash,
  concatBytes,
  rpIdHash,
} from '../src/index.ts';

export const SOFT_RP_ID = 'app.manateewallet.com';
export const SOFT_ORIGIN = 'https://app.manateewallet.com';
export const SOFT_FLAGS =
  AUTHENTICATOR_FLAGS.UP | AUTHENTICATOR_FLAGS.UV | AUTHENTICATOR_FLAGS.BE | AUTHENTICATOR_FLAGS.BS;

interface SoftOptions {
  readonly credentialId: Uint8Array;
  readonly rpId?: string;
  readonly origin?: string;
  readonly flags?: number;
  /** The PRF's own secret (32 bytes); defaults to a hash of the key's seed. */
  readonly prfSecret?: Uint8Array;
}

abstract class SoftPasskey {
  readonly credentialId: Uint8Array;
  readonly rpId: string;
  readonly origin: string;
  flags: number;
  counter = 0;
  protected readonly prfSecret: Uint8Array;

  constructor(options: SoftOptions, seed: Uint8Array) {
    this.credentialId = options.credentialId.slice();
    this.rpId = options.rpId ?? SOFT_RP_ID;
    this.origin = options.origin ?? SOFT_ORIGIN;
    this.flags = options.flags ?? SOFT_FLAGS;
    this.prfSecret = (options.prfSecret ?? sha256(concatBytes(new TextEncoder().encode('soft-prf'), seed))).slice();
  }

  /** The passkey's key with its algorithm. */
  abstract readonly key: PasskeyPublicKey;

  authenticatorData(): Uint8Array {
    const out = new Uint8Array(37);
    out.set(rpIdHash(this.rpId), 0);
    out[32] = this.flags;
    new DataView(out.buffer).setUint32(33, this.counter);
    return out;
  }

  clientDataJSON(challenge: Uint8Array, type = 'webauthn.get'): Uint8Array {
    const json = `{"type":"${type}","challenge":"${base64urlnopad.encode(challenge)}","origin":"${this.origin}","crossOrigin":false}`;
    return new TextEncoder().encode(json);
  }

  /** The PRF extension's output for `input` (a string is taken as its UTF-8 bytes): the same every time. */
  prf(input: Uint8Array | string): Uint8Array {
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
    return hmac(sha256, this.prfSecret, bytes);
  }

  /** The COSE_Key of the public key (CBOR). */
  abstract coseKey(): Uint8Array;

  /**
   * Authenticator data of a registration: the flags with AT, the AAGUID (zero),
   * the credential id and the COSE key.
   */
  registrationAuthenticatorData(): Uint8Array {
    const head = this.authenticatorData();
    head[32] = (head[32] as number) | 0x40;
    const id = this.credentialId;
    return concatBytes(head, new Uint8Array(16), new Uint8Array([id.length >> 8, id.length & 0xff]), id, this.coseKey());
  }

  abstract assert(challenge: Uint8Array, options?: { readonly type?: string }): WebAuthnAssertion;
}

/** CBOR head of a major type and length (definite, shortest form). */
function cborHead(major: number, n: number): Uint8Array {
  const m = major << 5;
  if (n < 24) return new Uint8Array([m | n]);
  if (n < 0x100) return new Uint8Array([m | 24, n]);
  if (n < 0x10000) return new Uint8Array([m | 25, n >> 8, n & 0xff]);
  return new Uint8Array([m | 26, n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
}
const cborInt = (v: number): Uint8Array => (v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v));
const cborBytes = (b: Uint8Array): Uint8Array => concatBytes(cborHead(2, b.length), b);

export class SoftAuthenticator extends SoftPasskey {
  readonly secretKey: Uint8Array;
  /** The 65-byte uncompressed point. */
  readonly publicKey: Uint8Array;

  constructor(options: SoftOptions & { readonly secretKey: Uint8Array }) {
    super(options, options.secretKey);
    this.secretKey = options.secretKey.slice();
    this.publicKey = p256.getPublicKey(this.secretKey, false);
  }

  get key(): Extract<PasskeyPublicKey, { algorithm: 'P-256' }> {
    return { algorithm: 'P-256', bytes: this.publicKey };
  }

  coseKey(): Uint8Array {
    return concatBytes(
      cborHead(5, 5),
      cborInt(1), cborInt(2),
      cborInt(3), cborInt(COSE_ALGORITHM['P-256']),
      cborInt(-1), cborInt(1),
      cborInt(-2), cborBytes(this.publicKey.subarray(1, 33)),
      cborInt(-3), cborBytes(this.publicKey.subarray(33)),
    );
  }

  /** A complete assertion over `challenge`, with a DER signature as browsers return it. */
  assert(challenge: Uint8Array, options: { readonly type?: string } = {}): WebAuthnAssertion {
    const authenticatorData = this.authenticatorData();
    const clientDataJSON = this.clientDataJSON(challenge, options.type);
    const signature = p256.sign(assertionMessageHash(authenticatorData, clientDataJSON), this.secretKey, {
      prehash: false,
      lowS: false,
      format: 'der',
    });
    return { authenticatorData, clientDataJSON, signature };
  }
}

const ML_DSA = { 'ML-DSA-44': ml_dsa44, 'ML-DSA-65': ml_dsa65, 'ML-DSA-87': ml_dsa87 } as const;

export class SoftMlDsaAuthenticator extends SoftPasskey {
  readonly param: MlDsaParam;
  readonly secretKey: Uint8Array;
  /** The raw ML-DSA public key. */
  readonly publicKey: Uint8Array;

  /** `seed` (32 bytes) is the FIPS 204 key generation seed; ML-DSA-87 by default. */
  constructor(options: SoftOptions & { readonly seed: Uint8Array; readonly param?: MlDsaParam }) {
    super(options, options.seed);
    this.param = options.param ?? 'ML-DSA-87';
    const kp = ML_DSA[this.param].keygen(options.seed);
    this.secretKey = kp.secretKey;
    this.publicKey = kp.publicKey;
  }

  get key(): Extract<PasskeyPublicKey, { algorithm: MlDsaParam }> {
    return { algorithm: this.param, bytes: this.publicKey };
  }

  /** COSE AKP key: `{1: 7, 3: alg, -1: pub}`. */
  coseKey(): Uint8Array {
    return concatBytes(
      cborHead(5, 3),
      cborInt(1), cborInt(7),
      cborInt(3), cborInt(COSE_ALGORITHM[this.param]),
      cborInt(-1), cborBytes(this.publicKey),
    );
  }

  /** A complete assertion over `challenge`: the raw ML-DSA signature, empty context, deterministic. */
  assert(challenge: Uint8Array, options: { readonly type?: string } = {}): WebAuthnAssertion {
    const authenticatorData = this.authenticatorData();
    const clientDataJSON = this.clientDataJSON(challenge, options.type);
    const signature = ML_DSA[this.param].sign(assertionMessage(authenticatorData, clientDataJSON), this.secretKey, { extraEntropy: false });
    return { authenticatorData, clientDataJSON, signature };
  }
}
