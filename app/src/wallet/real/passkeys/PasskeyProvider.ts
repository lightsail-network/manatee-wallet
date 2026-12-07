// Passkeys in the browser: the one place that talks WebAuthn. Implements the
// passkey parts of creating a wallet and signing in, and spec/formats.md
// sections 3, 4 and 10. Everything returned is checked here, so callers get
// either a usable result or one of three distinct failures.

import type { PasskeyPublicKey } from '@manatee/core';
import type { WebAuthnAssertion } from '@manatee/core';

/** Who the passkeys belong to: from the network configuration. */
export interface RelyingParty {
  /** WebAuthn RP ID, for example app.manateewallet.com, or localhost. */
  id: string;
  /** Shown by password managers. */
  name: string;
  /** The page origin passkeys are used on, for checking clientDataJSON. */
  origin: string;
}

export interface CreatePasskeyOptions {
  /** 41 bytes from @manatee/core buildUserId (spec section 4). */
  userId: Uint8Array;
  /** What the password manager shows, for example "Manatee Wallet CBQH…7K2M". */
  userName: string;
  /** Random. A new passkey's signature is not checked on chain. */
  challenge: Uint8Array;
  /** Passkeys already on this account, so the same authenticator is not used twice. */
  excludeCredentialIds?: readonly Uint8Array[];
  /** COSE algorithms for this passkey alone, in place of the provider's list (the person chose one). */
  algorithms?: readonly number[];
  signal?: AbortSignal;
  /** For the debug log only: what the ceremony is for, and how it was started. */
  purpose?: string;
  start?: string;
}

/** COSE algorithm id of ES256 (P-256). */
export const ES256 = -7;

export interface CreatedPasskey {
  credentialId: Uint8Array;
  /**
   * The passkey's key with its algorithm, the one the password manager chose
   * among those offered: P-256 (a checked point) or ML-DSA-44/65/87 (RFC 9964,
   * the raw key of exactly its length).
   */
  publicKey: PasskeyPublicKey;
  /** credProps.rk: true when discoverable; null when the browser did not say. */
  discoverable: boolean | null;
  /** Whether the authenticator said it supports PRF; null when it did not say. */
  prfEnabled: boolean | null;
  /** The PRF output at creation, when the browser gave one (spec section 3). */
  prf: Uint8Array | null;
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
}

export interface GetAssertionOptions {
  /** 32 bytes, supplied by the caller: an authorisation digest (spec section 10). */
  challenge: Uint8Array;
  /** Only these passkeys; omitted or empty for any discoverable passkey of this RP. */
  credentialIds?: readonly Uint8Array[];
  signal?: AbortSignal;
  /** For the debug log only: what the ceremony is for, and how it was started. */
  purpose?: string;
  start?: string;
}

export interface PasskeyAssertion extends WebAuthnAssertion {
  credentialId: Uint8Array;
  /** The passkey's user.id; null when the authenticator did not return it. */
  userHandle: Uint8Array | null;
  /** The PRF output for the wallet's salt: 32 bytes. */
  prf: Uint8Array;
}

/** Why a ceremony failed, when it was neither cancelled nor missing PRF. */
export type PasskeyProblem =
  /** No WebAuthn, or the browser refused the request as unsupported. */
  | 'not-supported'
  /** The new passkey is not ES256 (P-256). */
  | 'not-es256'
  /** The public key is malformed or not on the P-256 curve. */
  | 'bad-public-key'
  /** The authenticator did not verify the user (no UV flag). */
  | 'user-not-verified'
  /** A passkey from excludeCredentialIds is on this authenticator already. */
  | 'exists'
  /** Wrong origin or RP ID. */
  | 'security'
  /** The response does not check out (type, challenge, origin, RP ID hash, flags). */
  | 'invalid-response'
  | 'unknown';

export type CeremonyResult<T> =
  | { ok: true; value: T }
  /** The person dismissed the prompt, it timed out, or no passkey was there to choose. */
  | { ok: false; reason: 'cancelled' }
  /** The passkey works but gave no PRF output: this browser cannot run the wallet. */
  /** detail: for the development diagnostic, what the PRF result looked like (never its bytes). */
  | { ok: false; reason: 'prf-unavailable'; detail?: string }
  | { ok: false; reason: 'failed'; problem: PasskeyProblem; message: string };

/** What the browser says it can do. A hint only: PRF is checked for real after creating. */
export interface PasskeyCapabilities {
  webauthn: boolean;
  /** null: the browser did not say. */
  prf: boolean | null;
  userVerifyingPlatformAuthenticator: boolean | null;
}

export interface PasskeyProvider {
  readonly relyingParty: RelyingParty;
  capabilities(): Promise<PasskeyCapabilities>;
  /**
   * Creates a passkey: ES256 only, resident key and user verification
   * required, PRF and credProps requested. Starts the ceremony before its
   * first await, so calling it inside a tap handler keeps the user activation.
   */
  create(options: CreatePasskeyOptions): Promise<CeremonyResult<CreatedPasskey>>;
  /**
   * An assertion with user verification and PRF. Same synchronous start as
   * create(). Fails with "prf-unavailable" when no PRF output comes back.
   */
  get(options: GetAssertionOptions): Promise<CeremonyResult<PasskeyAssertion>>;
  /** Tells the password manager a passkey is gone, where the browser supports that; otherwise nothing. */
  signalUnknown(credentialId: Uint8Array): Promise<void>;
  /**
   * Tells the password manager the name to show for the wallet's passkeys
   * (the user with this id), where the browser supports that
   * (signalCurrentUserDetails); otherwise nothing. Never fails.
   */
  signalUserDetails(userId: Uint8Array, name: string): Promise<void>;
  /**
   * Debug self-test: one assertion with a random challenge, with or without
   * PRF, checked for nothing and sent nowhere; the debug log describes it.
   * Starts before its first await, for a tap handler. The outcome in a word.
   */
  probe?(options: { credentialIds: readonly Uint8Array[]; prf: boolean; purpose: string }): Promise<ProbeOutcome>;
}

/** ok, ok without PRF (asked for), cancelled, or failed with the error's name. */
export type ProbeOutcome = 'ok' | 'no-prf' | 'cancelled' | `failed: ${string}`;

/** The PRF salt: the UTF-8 bytes of "manatee-wallet/prf/v1" (spec section 3). */
export { PRF_INPUT } from '@manatee/core';
