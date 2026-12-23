// What a passkey's confirmation signs with, for the wallet and for the
// authorisation page: the signers of its rule, and their signatures over a
// digest. What a missing signer or key means is each caller's to say. The PRF
// output stays the caller's to wipe; a key derived from it here is wiped here.

import { type ChainConfig, mlDsaSignature, passkeySignature } from '@manatee/chain';
import { type PasskeyPublicKey, type PasskeyRule, type Signer, type SignerSignature, deriveHardeningKeyPair, wipe } from '@manatee/core';
import type { CeremonyResult, PasskeyAssertion } from './passkeys/PasskeyProvider';

/** The signers of a passkey's rule, each null when the rule has none; `hardening` is looked for in a hardened rule only. */
export function signersOf(cfg: ChainConfig, rule: PasskeyRule): { passkey: Signer | null; hardening: Signer | null } {
  const on = (verifier: string | undefined) => rule.rule.signers.find((x) => x.type === 'External' && x.verifier === verifier) ?? null;
  return {
    passkey: on(rule.kind === 'ml-dsa-passkey' ? cfg.contracts.mlDsaPasskeyVerifier : cfg.contracts.p256Verifier),
    hardening: rule.kind === 'p256-hardened' ? on(cfg.contracts.mlDsaVerifier) : null,
  };
}

/** The passkey's signature, and with a hardening signer the ML-DSA key's from the same PRF output. */
export function signaturesFor(
  signers: { passkey: Signer; hardening: Signer | null },
  a: PasskeyAssertion,
  { passkeyKey, contractId, digest }: {
    /** An ML-DSA passkey's key: its signature carries it. */
    passkeyKey: PasskeyPublicKey | undefined;
    contractId: Uint8Array;
    digest: Uint8Array;
  },
): SignerSignature[] {
  const out = [passkeySignature(signers.passkey, a, passkeyKey)];
  if (signers.hardening) out.push(hardeningSignature(signers.hardening, a.prf, contractId, digest));
  return out;
}

/** The hardening key's signature over a digest: its key pair from the PRF output, used once. */
export function hardeningSignature(signer: Signer, prf: Uint8Array, contractId: Uint8Array, digest: Uint8Array): SignerSignature {
  const pair = deriveHardeningKeyPair(prf, contractId);
  try {
    return mlDsaSignature(signer, pair, digest);
  } finally {
    wipe(pair.secretKey);
  }
}

/** An assertion that ended after its ceremony was given up: its PRF output is not kept. */
export function lateAssertion(late: CeremonyResult<PasskeyAssertion>): void {
  if (late.ok) wipe(late.value.prf);
}
