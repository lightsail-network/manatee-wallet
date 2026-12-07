// A PasskeyProvider in software, for tests: passkeys are core's
// SoftAuthenticator (plain private keys, deterministic signatures) and the
// PRF is a keyed hash, so every run gives the same bytes. Each instance is
// one device's password manager; a second instance with another seed is
// "another device". Never for real funds.

import { ascii, COSE_ALGORITHM, equalBytes, hkdfSeed, PRF_INPUT, type MlDsaParam, type PasskeyPublicKey } from '@manatee/core';
import { SoftAuthenticator, SoftMlDsaAuthenticator } from '@manatee/core/testing';
import type {
  CeremonyResult,
  CreatedPasskey,
  CreatePasskeyOptions,
  GetAssertionOptions,
  PasskeyAssertion,
  PasskeyCapabilities,
  PasskeyProvider,
  RelyingParty,
} from './PasskeyProvider';
import { ES256 } from './PasskeyProvider';

const PRF_SALT = ascii(PRF_INPUT);

interface SoftCredential {
  /** A P-256 passkey, or an ML-DSA one (RFC 9964, as 1Password makes them). */
  authenticator: SoftAuthenticator | SoftMlDsaAuthenticator;
  userId: Uint8Array;
  /** user.name at creation: what a password manager shows as the username. */
  userName: string;
  prfSecret: Uint8Array;
}

export interface SoftPasskeyProviderOptions {
  relyingParty: RelyingParty;
  /** Any bytes; the same seed gives the same passkeys. */
  seed: Uint8Array;
  /**
   * on: PRF at creation and in assertions (like Chrome with a platform passkey).
   * at-get-only: no PRF output at creation, only in assertions.
   * none: no PRF at all (an unsupported environment).
   */
  prf?: 'on' | 'at-get-only' | 'none';
  /** The key of the passkeys it makes: P-256 (the default) or an ML-DSA parameter set. */
  algorithm?: 'P-256' | MlDsaParam;
  /**
   * The COSE algorithms the wallet offers, as BrowserPasskeyProvider's
   * (ES256 only by default). A creation whose list lacks the key it makes
   * fails as not supported, like a password manager that cannot make any.
   */
  algorithms?: readonly number[];
}

export class SoftPasskeyProvider implements PasskeyProvider {
  readonly relyingParty: RelyingParty;
  private readonly seed: Uint8Array;
  private readonly prfMode: 'on' | 'at-get-only' | 'none';
  private readonly stored: SoftCredential[] = [];
  private readonly forgotten: Uint8Array[] = [];
  private cancelNextCeremony = false;
  private chosen: Uint8Array | null = null;
  private otherAuthenticator = false;
  private prfTwist: string | null = null;
  private creationTwistOnce = false;
  private varyPerGet = false;
  private getCount = 0;
  private created = 0;
  private algorithm: 'P-256' | MlDsaParam;
  private readonly algorithms: readonly number[];
  /** The algorithm lists of the creations so far, for tests. */
  readonly offered: (readonly number[])[] = [];

  constructor(options: SoftPasskeyProviderOptions) {
    this.relyingParty = options.relyingParty;
    this.seed = options.seed.slice();
    this.prfMode = options.prf ?? 'on';
    this.algorithm = options.algorithm ?? 'P-256';
    this.algorithms = options.algorithms?.length ? options.algorithms : [ES256];
  }

  /** The passkeys made from now on use this key (a password manager that makes ML-DSA passkeys, or not). */
  makeKeys(algorithm: 'P-256' | MlDsaParam): void {
    this.algorithm = algorithm;
  }

  /** The next ceremony ends as if the person dismissed the prompt. */
  cancelNext(): void {
    this.cancelNextCeremony = true;
  }

  /** The passkey the person picks at the next prompt that offers any (by default the newest). */
  pickNext(credentialId: Uint8Array): void {
    this.chosen = credentialId.slice();
  }

  /**
   * The next passkey is made on another authenticator the person picks in
   * the prompt (a security key, another password manager), so the ones to
   * exclude are not there.
   */
  pickOtherAuthenticatorNext(): void {
    this.otherAuthenticator = true;
  }

  /**
   * From now on every PRF output differs from before (null: back to the
   * original): a platform whose PRF does not give the same output, or another
   * device whose PRF differs for the same synced passkey.
   */
  twistPrf(label: string | null): void {
    this.prfTwist = label;
  }

  /** Every confirmation from now on gives another PRF output (false: back to steady): a passkey whose PRF cannot be relied on. */
  varyPrfPerGet(vary: boolean): void {
    this.varyPerGet = vary;
  }

  /** The next creation's PRF output differs from what later confirmations give. */
  twistCreationPrfOnce(): void {
    this.creationTwistOnce = true;
  }

  /** Credential IDs this "device" holds, newest last. */
  /** The keys of the passkeys it holds, oldest first. */
  publicKeys(): PasskeyPublicKey[] {
    return this.stored.map((c) => c.authenticator.key);
  }

  credentialIds(): Uint8Array[] {
    return this.stored.map((c) => c.authenticator.credentialId);
  }

  /** Credential IDs passed to signalUnknown(). */
  signalled(): Uint8Array[] {
    return this.forgotten.map((id) => id.slice());
  }

  /** What signalUserDetails() was told, in order. */
  readonly userDetails: { userId: Uint8Array; name: string }[] = [];

  /** Like a browser: the passkeys whose user.id is exactly `userId` take the new name; any other id changes nothing. */
  async signalUserDetails(userId: Uint8Array, name: string): Promise<void> {
    this.userDetails.push({ userId: userId.slice(), name });
    for (const c of this.stored) if (equalBytes(c.userId, userId)) c.userName = name;
  }

  /** The user name each stored passkey has now: from creation, or from a later signal that named its user.id. */
  userNames(): string[] {
    return this.stored.map((c) => c.userName);
  }

  async capabilities(): Promise<PasskeyCapabilities> {
    return { webauthn: true, prf: this.prfMode !== 'none', userVerifyingPlatformAuthenticator: true };
  }

  async create(options: CreatePasskeyOptions): Promise<CeremonyResult<CreatedPasskey>> {
    if (this.takeCancel() || options.signal?.aborted) return { ok: false, reason: 'cancelled' };
    const offered = options.algorithms?.length ? options.algorithms : this.algorithms;
    this.offered.push(offered.slice());
    if (!offered.includes(COSE_ALGORITHM[this.algorithm])) return { ok: false, reason: 'failed', problem: 'not-supported', message: `makes ${this.algorithm} passkeys only` };
    const elsewhere = this.otherAuthenticator;
    this.otherAuthenticator = false;
    for (const id of elsewhere ? [] : (options.excludeCredentialIds ?? [])) {
      if (this.find(id)) return { ok: false, reason: 'failed', problem: 'exists', message: 'already on this device' };
    }
    const n = this.created;
    this.created += 1;
    const where = { credentialId: this.derive(`id/${n}`).slice(0, 16), rpId: this.relyingParty.id, origin: this.relyingParty.origin };
    const authenticator =
      this.algorithm === 'P-256'
        ? new SoftAuthenticator({ secretKey: this.derive(`key/${n}`), ...where })
        : new SoftMlDsaAuthenticator({ seed: this.derive(`key/${n}`), param: this.algorithm, ...where });
    const credential: SoftCredential = { authenticator, userId: options.userId.slice(), userName: options.userName, prfSecret: this.derive(`prf/${n}`) };
    this.stored.push(credential);
    return {
      ok: true,
      value: {
        credentialId: authenticator.credentialId.slice(),
        publicKey: { algorithm: authenticator.key.algorithm, bytes: authenticator.key.bytes.slice() },
        discoverable: true,
        prfEnabled: this.prfMode !== 'none',
        prf: this.prfMode === 'on' ? this.prfOf(credential, this.takeCreationTwist() ? 'at creation' : this.prfTwist) : null,
        authenticatorData: authenticator.authenticatorData(),
        clientDataJSON: authenticator.clientDataJSON(options.challenge, 'webauthn.create'),
      },
    };
  }

  async get(options: GetAssertionOptions): Promise<CeremonyResult<PasskeyAssertion>> {
    if (this.takeCancel() || options.signal?.aborted) return { ok: false, reason: 'cancelled' };
    if (options.challenge.length !== 32) return { ok: false, reason: 'failed', problem: 'unknown', message: 'the challenge must be 32 bytes' };
    const allowed = options.credentialIds ?? [];
    // Like a browser: nothing to choose from ends the same way as dismissing.
    const picked = this.chosen ? this.find(this.chosen) : undefined;
    this.chosen = null;
    const credential = allowed.length ? allowed.map((id) => this.find(id)).find((c) => c !== undefined) : (picked ?? this.stored[this.stored.length - 1]);
    if (!credential) return { ok: false, reason: 'cancelled' };
    if (this.prfMode === 'none') return { ok: false, reason: 'prf-unavailable' };
    const assertion = credential.authenticator.assert(options.challenge);
    return {
      ok: true,
      value: {
        ...assertion,
        credentialId: credential.authenticator.credentialId.slice(),
        userHandle: credential.userId.slice(),
        prf: this.prfOf(credential, this.varyPerGet ? `get ${(this.getCount += 1)}` : this.prfTwist),
      },
    };
  }

  async signalUnknown(credentialId: Uint8Array): Promise<void> {
    this.forgotten.push(credentialId.slice());
    const index = this.stored.findIndex((c) => equalBytes(c.authenticator.credentialId, credentialId));
    if (index >= 0) this.stored.splice(index, 1);
  }

  private takeCreationTwist(): boolean {
    const twist = this.creationTwistOnce;
    this.creationTwistOnce = false;
    return twist;
  }

  private prfOf(credential: SoftCredential, twist: string | null): Uint8Array {
    return twist === null ? prf(credential) : hkdfSeed(credential.prfSecret, ascii(`${PRF_INPUT}/${twist}`));
  }

  private find(id: Uint8Array): SoftCredential | undefined {
    return this.stored.find((c) => equalBytes(c.authenticator.credentialId, id));
  }

  private takeCancel(): boolean {
    const cancel = this.cancelNextCeremony;
    this.cancelNextCeremony = false;
    return cancel;
  }

  private derive(label: string): Uint8Array {
    return hkdfSeed(this.seed, ascii(`manatee-wallet/soft-passkey/${label}`));
  }
}

/** Deterministic stand-in for the authenticator's PRF over the wallet's salt. */
function prf(credential: SoftCredential): Uint8Array {
  return hkdfSeed(credential.prfSecret, PRF_SALT);
}
