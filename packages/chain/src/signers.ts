/**
 * Signers for a smart account's authorisation entries.
 *
 * Each takes the signer exactly as it is stored on the account (its
 * `key_data` must match byte for byte) and the means to sign. WebAuthn itself
 * stays with the caller: a passkey signer gets an `assert(challenge)` function.
 */
import {
  type MlDsaKeyPair,
  type PasskeyPublicKey,
  mlDsaPasskeySigData,
  parseMlDsaPasskeyKeyData,
  verifyMlDsaPasskeySignature,
  type Signer,
  type SignerSignature,
  type WebAuthnAssertion,
  deriveHardeningKeyPair,
  equalBytes,
  mlDsaAuthSigData,
  mlDsaPublicKeyHash,
  parseMlDsaKeyData,
  parsePasskeyKeyData,
  passkeySigData,
  verifyPasskeySignature,
  derSignatureToCompact,
  wipe,
} from '@manatee/core';
import type { AccountSigner } from './invoke.ts';

export class SignerMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignerMismatchError';
  }
}

function external(signer: Signer): Extract<Signer, { type: 'External' }> {
  if (signer.type !== 'External') throw new SignerMismatchError('not an external signer');
  return signer;
}

/** One ML-DSA signer's signature. Checks the key is the one in `key_data`. */
export function mlDsaSignature(
  signer: Signer,
  keyPair: MlDsaKeyPair,
  digest: Uint8Array,
  options: { readonly deterministic?: boolean } = {},
): SignerSignature {
  const s = external(signer);
  const keyData = parseMlDsaKeyData(s.keyData);
  if (!equalBytes(keyData.publicKeyHash, mlDsaPublicKeyHash(keyPair.publicKey))) {
    throw new SignerMismatchError('this ML-DSA key is not the signer');
  }
  return { signer, sigData: mlDsaAuthSigData(keyPair, digest, options) };
}

/**
 * One passkey signer's signature from an assertion over the digest. Checks
 * the signature locally first. A P-256 passkey's key is in its `key_data`;
 * an ML-DSA passkey's is not, so `publicKey` is required for one (from the
 * registry, `readRegisteredKey`, or kept since its creation): it must hash to
 * the `key_data` and be of its parameter set, and it goes into `sig_data`.
 */
export function passkeySignature(signer: Signer, assertion: WebAuthnAssertion, publicKey?: PasskeyPublicKey): SignerSignature {
  const s = external(signer);
  if (publicKey !== undefined && publicKey.algorithm !== 'P-256') {
    let keyData;
    try {
      keyData = parseMlDsaPasskeyKeyData(s.keyData);
    } catch {
      throw new SignerMismatchError('this signer is not an ML-DSA passkey');
    }
    if (keyData.algorithm !== publicKey.algorithm || !equalBytes(keyData.publicKeyHash, mlDsaPublicKeyHash(publicKey.bytes))) {
      throw new SignerMismatchError('this ML-DSA key is not the passkey signer');
    }
    if (!verifyMlDsaPasskeySignature(publicKey.algorithm, publicKey.bytes, assertion.authenticatorData, assertion.clientDataJSON, assertion.signature)) {
      throw new SignerMismatchError('the assertion was not made by this passkey');
    }
    return { signer, sigData: mlDsaPasskeySigData({ publicKey, ...assertion }) };
  }
  let parsed;
  try {
    parsed = parsePasskeyKeyData(s.keyData);
  } catch {
    throw new SignerMismatchError('not a P-256 passkey signer (an ML-DSA passkey needs its public key)');
  }
  const { publicKey: p256Key } = parsed;
  if (publicKey !== undefined && !equalBytes(publicKey.bytes, p256Key)) throw new SignerMismatchError('this P-256 key is not the passkey signer');
  const compact = derSignatureToCompact(assertion.signature);
  if (!verifyPasskeySignature(p256Key, assertion.authenticatorData, assertion.clientDataJSON, compact)) {
    throw new SignerMismatchError('the assertion was not made by this passkey');
  }
  return { signer, sigData: passkeySigData(assertion) };
}

/** The recovery code signs: one ML-DSA-87 signer. */
export function recoveryCodeAccountSigner(
  signer: Signer,
  keyPair: MlDsaKeyPair,
  options: { readonly deterministic?: boolean } = {},
): AccountSigner {
  return async (request) => [mlDsaSignature(signer, keyPair, request.digest, options)];
}

/** Several keys of one rule (a threshold recovery, for example): every signature is collected. */
export function combinedAccountSigner(...signers: readonly AccountSigner[]): AccountSigner {
  return async (request) => (await Promise.all(signers.map((s) => s(request)))).flat();
}

export interface PasskeySignerParams {
  /** The passkey's signer as stored on the account. */
  readonly signer: Signer;
  /** The passkey's key: required for an ML-DSA passkey (its key goes into every signature), optional for P-256. */
  readonly publicKey?: PasskeyPublicKey;
  /** Makes a WebAuthn assertion over `challenge` (with user verification). */
  readonly assert: (challenge: Uint8Array) => Promise<WebAuthnAssertion>;
  /**
   * For a P-256 passkey with post-quantum protection: the hardening signer
   * as stored, and how to get the PRF output of the same confirmation. The
   * hardening key is derived, used once and wiped. Refused with an ML-DSA
   * passkey, which has no hardening.
   */
  readonly hardening?: {
    readonly signer: Signer;
    readonly contractId: Uint8Array;
    /** The PRF output of the confirmation just made. */
    readonly prf: () => Promise<Uint8Array> | Uint8Array;
  };
}

/** A passkey signs (one confirmation); with hardening, its derived ML-DSA key signs too. */
export function passkeyAccountSigner(params: PasskeySignerParams): AccountSigner {
  if (params.hardening !== undefined && params.publicKey !== undefined && params.publicKey.algorithm !== 'P-256') {
    throw new SignerMismatchError('an ML-DSA passkey has no hardening key');
  }
  return async (request) => {
    const assertion = await params.assert(request.digest);
    const out = [passkeySignature(params.signer, assertion, params.publicKey)];
    if (params.hardening !== undefined) {
      const prf = await params.hardening.prf();
      const keyPair = deriveHardeningKeyPair(prf, params.hardening.contractId);
      try {
        out.push(mlDsaSignature(params.hardening.signer, keyPair, request.digest));
      } finally {
        wipe(keyPair.secretKey);
      }
    }
    return out;
  };
}
