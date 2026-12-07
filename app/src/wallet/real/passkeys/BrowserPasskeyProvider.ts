// PasskeyProvider over navigator.credentials. Each ceremony is started
// before the first await (see PasskeyProvider), and every response is
// checked with @manatee/core before it is handed back.

import { PRF_INPUT, checkAssertion, passkeyAlgorithmOfCose, passkeyPublicKey, passkeyPublicKeyFromSpki, type PasskeyPublicKey } from '@manatee/core';
import { toBase64Url } from '../../../lib/base64url';
import { beginCeremony, endCeremony, flagsOf, now, shortId, type CeremonyEntry, type CeremonyKind, type ReturnedCredential } from '../../../debug/passkeyLog';
import type {
  ProbeOutcome,
  CeremonyResult,
  CreatedPasskey,
  CreatePasskeyOptions,
  GetAssertionOptions,
  PasskeyAssertion,
  PasskeyCapabilities,
  PasskeyProblem,
  PasskeyProvider,
  RelyingParty,
} from './PasskeyProvider';
import { ES256 } from './PasskeyProvider';
import { p256PointFromSpki, isOnP256 } from './publicKey';
import { authDataOfAttestation, bytesOf, coseKeyOfAuthData, credentialIdOfAuthData, ML_DSA_PUBLIC_KEY_LENGTH, prfBytesOf, shapeOf } from './responseShapes';

/** The longest credential id the account's key data can hold (spec/formats.md): 159 bytes for P-256, 189 for ML-DSA. */
const CREDENTIAL_ID_MAX = { p256: 159, mlDsa: 189 } as const;
const TIMEOUT_MS = 5 * 60 * 1000;
const PRF_SALT = new TextEncoder().encode(PRF_INPUT);

/** The static side of PublicKeyCredential that the provider uses; all optional, as browsers differ. */
export interface PublicKeyCredentialStatics {
  getClientCapabilities?: () => Promise<Record<string, boolean | undefined>>;
  isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean>;
  signalUnknownCredential?: (options: { rpId: string; credentialId: string }) => Promise<void>;
  signalCurrentUserDetails?: (options: { rpId: string; userId: string; name: string; displayName: string }) => Promise<void>;
}

export interface BrowserPasskeyProviderOptions {
  relyingParty: RelyingParty;
  /** Defaults to navigator.credentials. */
  credentials?: Pick<CredentialsContainer, 'create' | 'get'>;
  /** Defaults to window.PublicKeyCredential. */
  publicKeyCredential?: PublicKeyCredentialStatics;
  /**
   * The algorithms a new passkey may use, in order of preference: ES256 only
   * (the default, what the wallet asks for), or ML-DSA too for tests and a
   * future opt-in, on a network with its contracts. The password manager picks.
   */
  algorithms?: readonly number[];
}

export class BrowserPasskeyProvider implements PasskeyProvider {
  readonly relyingParty: RelyingParty;
  private readonly credentials: Pick<CredentialsContainer, 'create' | 'get'> | undefined;
  private readonly statics: PublicKeyCredentialStatics | undefined;
  private readonly algorithms: readonly number[];

  constructor(options: BrowserPasskeyProviderOptions) {
    this.relyingParty = options.relyingParty;
    this.algorithms = options.algorithms?.length ? options.algorithms : [ES256];
    this.credentials = options.credentials ?? (typeof navigator === 'undefined' ? undefined : navigator.credentials);
    this.statics = options.publicKeyCredential ?? (typeof PublicKeyCredential === 'undefined' ? undefined : (PublicKeyCredential as unknown as PublicKeyCredentialStatics));
  }

  async capabilities(): Promise<PasskeyCapabilities> {
    if (!this.credentials || !this.statics) return { webauthn: false, prf: false, userVerifyingPlatformAuthenticator: false };
    let prf: boolean | null = null;
    let platform: boolean | null = null;
    try {
      const caps = await this.statics.getClientCapabilities?.();
      if (caps) {
        prf = typeof caps['extension:prf'] === 'boolean' ? caps['extension:prf'] : null;
        platform = typeof caps.userVerifyingPlatformAuthenticator === 'boolean' ? caps.userVerifyingPlatformAuthenticator : null;
      }
      if (platform === null && this.statics.isUserVerifyingPlatformAuthenticatorAvailable) {
        platform = await this.statics.isUserVerifyingPlatformAuthenticatorAvailable();
      }
    } catch {
      // A hint only.
    }
    return { webauthn: true, prf, userVerifyingPlatformAuthenticator: platform };
  }

  create(options: CreatePasskeyOptions): Promise<CeremonyResult<CreatedPasskey>> {
    return this.createWith(options, options.algorithms?.length ? options.algorithms : this.algorithms);
  }

  private createWith(options: CreatePasskeyOptions, offered: readonly number[]): Promise<CeremonyResult<CreatedPasskey>> {
    const credentials = this.credentials;
    if (!credentials) return Promise.resolve(failed('not-supported', 'WebAuthn is not available'));
    const publicKey: PublicKeyCredentialCreationOptions = {
      rp: { id: this.relyingParty.id, name: this.relyingParty.name },
      user: { id: buffer(options.userId), name: options.userName, displayName: options.userName },
      challenge: buffer(options.challenge),
      pubKeyCredParams: offered.map((alg) => ({ type: 'public-key' as const, alg })),
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none',
      excludeCredentials: (options.excludeCredentialIds ?? []).map((id) => ({ type: 'public-key', id: buffer(id) })),
      timeout: TIMEOUT_MS,
      extensions: { credProps: true, ...prfExtension() },
    };
    // Started here, before any await: the tap that led here still counts.
    const started = now();
    const created = credentials.create({ publicKey, ...(options.signal ? { signal: options.signal } : {}) });
    const entry = beginCeremony({
      kind: 'create',
      purpose: options.purpose ?? 'unlabelled',
      start: options.start ?? '-',
      rpId: this.relyingParty.id,
      credentials: (options.excludeCredentialIds ?? []).map(shortId),
      extensions: ['prf-eval', 'credProps'],
      algorithms: [...offered],
      userVerification: 'required',
    });
    const pending = watch(entry, started, created, 'create');
    if (offered.length === 1) return finish(entry, settle(pending, (credential) => this.readCreated(credential, options, offered)));
    // A browser that will not take the algorithm ids it does not know: once more with ES256 alone.
    return pending.then(
      (credential) => finish(entry, settle(Promise.resolve(credential), (c) => this.readCreated(c, options, offered))),
      (error: unknown) => {
        if (!refusedAlgorithms(error)) return finish(entry, settle(Promise.reject(error), (c) => this.readCreated(c, options, offered)));
        endCeremony(entry, 'refused the algorithm ids; asking again with ES256 alone');
        return this.createWith(options, [ES256]);
      },
    );
  }

  get(options: GetAssertionOptions): Promise<CeremonyResult<PasskeyAssertion>> {
    const credentials = this.credentials;
    if (!credentials) return Promise.resolve(failed('not-supported', 'WebAuthn is not available'));
    if (options.challenge.length !== 32) return Promise.resolve(failed('unknown', 'the challenge must be 32 bytes'));
    const publicKey: PublicKeyCredentialRequestOptions = {
      challenge: buffer(options.challenge),
      rpId: this.relyingParty.id,
      allowCredentials: (options.credentialIds ?? []).map((id) => ({ type: 'public-key', id: buffer(id) })),
      userVerification: 'required',
      timeout: TIMEOUT_MS,
      extensions: prfExtension(),
    };
    // Started here, before any await: the tap that led here still counts.
    const started = now();
    const pending = credentials.get({ publicKey, ...(options.signal ? { signal: options.signal } : {}) });
    const entry = beginCeremony({
      kind: 'get',
      purpose: options.purpose ?? 'unlabelled',
      start: options.start ?? '-',
      rpId: this.relyingParty.id,
      credentials: (options.credentialIds ?? []).map(shortId),
      extensions: ['prf-eval'],
      userVerification: 'required',
    });
    return finish(entry, settle(watch(entry, started, pending, 'get'), (credential) => this.readAssertion(credential, options)));
  }

  probe(options: { credentialIds: readonly Uint8Array[]; prf: boolean; purpose: string }): Promise<ProbeOutcome> {
    const credentials = this.credentials;
    if (!credentials) return Promise.resolve('failed: no WebAuthn');
    const publicKey: PublicKeyCredentialRequestOptions = {
      challenge: buffer(crypto.getRandomValues(new Uint8Array(32))),
      rpId: this.relyingParty.id,
      allowCredentials: options.credentialIds.map((id) => ({ type: 'public-key', id: buffer(id) })),
      userVerification: 'required',
      timeout: TIMEOUT_MS,
      ...(options.prf ? { extensions: prfExtension() } : {}),
    };
    // Started here, before any await: each signature needs its own tap.
    const started = now();
    const pending = credentials.get({ publicKey });
    const entry = beginCeremony({
      kind: 'get',
      purpose: options.purpose,
      start: 'tap',
      rpId: this.relyingParty.id,
      credentials: options.credentialIds.map(shortId),
      extensions: options.prf ? ['prf-eval'] : [],
      userVerification: 'required',
    });
    return watch(entry, started, pending, 'get').then(
      (credential): ProbeOutcome => {
        if (credential === null) return 'cancelled';
        const pkc = asPublicKeyCredential(credential);
        return options.prf && !(pkc && prfCameBack(pkc)) ? 'no-prf' : 'ok';
      },
      (error: unknown): ProbeOutcome => `failed: ${isRecord(error) && typeof error.name === 'string' ? error.name : 'error'}`,
    ).then((outcome) => {
      endCeremony(entry, outcome);
      return outcome;
    });
  }

  async signalUnknown(credentialId: Uint8Array): Promise<void> {
    try {
      await this.statics?.signalUnknownCredential?.({ rpId: this.relyingParty.id, credentialId: toBase64Url(credentialId) });
    } catch {
      // Nothing to do: the password manager simply keeps the passkey.
    }
  }

  /**
   * A passkey was made, but it cannot be used: the password manager is told
   * to forget it (where it listens), so it does not linger unused.
   */
  async signalUserDetails(userId: Uint8Array, name: string): Promise<void> {
    try {
      await this.statics?.signalCurrentUserDetails?.({ rpId: this.relyingParty.id, userId: toBase64Url(userId), name, displayName: name });
    } catch {
      // Not supported, or refused: the password manager keeps the name it has.
    }
  }

  private async refuseCreated(credentialId: Uint8Array | null, problem: PasskeyProblem, message: string): Promise<CeremonyResult<never>> {
    if (credentialId && credentialId.length > 0) await this.signalUnknown(credentialId);
    return failed(problem, message);
  }

  private async readCreated(credential: Credential | null, options: CreatePasskeyOptions, offered: readonly number[]): Promise<CeremonyResult<CreatedPasskey>> {
    const pkc = asPublicKeyCredential(credential);
    const response = pkc?.response;
    if (!pkc || !isAttestationResponse(response)) return failed('invalid-response', 'not a public key credential');
    const credentialId = bytesOf(pkc.rawId);
    const result = await this.readCreatedResponse(pkc, response, credentialId, options, offered);
    return result.ok ? result : this.refuseCreated(credentialId, result.reason === 'failed' ? result.problem : 'invalid-response', result.reason === 'failed' ? result.message : result.reason);
  }

  private async readCreatedResponse(
    pkc: PublicKeyCredential,
    response: AuthenticatorAttestationResponse,
    credentialId: Uint8Array | null,
    options: CreatePasskeyOptions,
    offered: readonly number[],
  ): Promise<CeremonyResult<CreatedPasskey>> {
    const clientDataJSON = bytesOf(response.clientDataJSON);
    // The authenticator data: from the getter, or out of the attestation object when the getter gives nothing.
    const fromGetter = typeof response.getAuthenticatorData === 'function' ? bytesOf(call(() => response.getAuthenticatorData())) : null;
    const authenticatorData = fromGetter && fromGetter.length > 0 ? fromGetter : authDataOfAttestation(bytesOf(response.attestationObject));
    if (!credentialId || !clientDataJSON || !authenticatorData) {
      return failed('invalid-response', `rawId ${shapeOf(pkc.rawId)}, clientDataJSON ${shapeOf(response.clientDataJSON)}, authenticator data ${authenticatorData ? 'present' : 'missing'}`);
    }
    if (credentialId.length < 1 || credentialId.length > CREDENTIAL_ID_MAX.mlDsa) return failed('not-supported', `credential id of ${credentialId.length} bytes`);
    // The credential id the authenticator data carries must be the one the browser reports.
    const embedded = credentialIdOfAuthData(authenticatorData);
    if (embedded && !equalBytes(embedded, credentialId)) return failed('invalid-response', 'rawId and the authenticator data name different credentials');

    // The public key, two ways: the browser's getters, and the COSE key in the authenticator data.
    const getters = typeof response.getPublicKey === 'function' && typeof response.getPublicKeyAlgorithm === 'function';
    const getterAlg = getters ? call(() => response.getPublicKeyAlgorithm()) : null;
    const spki = getters ? bytesOf(call(() => response.getPublicKey())) : null;
    const getterPoint = spki ? p256PointFromSpki(spki) : null;
    const cose = coseKeyOfAuthData(authenticatorData);
    const alg = typeof getterAlg === 'number' ? getterAlg : (cose?.alg ?? null);
    if (alg === null) return failed('not-supported', `no public key in the response (getters ${getters ? 'present' : 'missing'}, COSE key ${cose ? 'present' : 'missing'})`);
    // Only an algorithm that was offered, and the same one both ways.
    const algorithm = offered.includes(alg) ? passkeyAlgorithmOfCose(alg) : null;
    if (algorithm === null || (cose && cose.alg !== alg)) return failed('not-es256', `algorithm ${alg} (offered ${offered.join(', ')})`);
    if (alg === ES256 && credentialId.length > CREDENTIAL_ID_MAX.p256) return failed('not-supported', `credential id of ${credentialId.length} bytes`);
    let publicKey: PasskeyPublicKey;
    if (alg === ES256) {
      if (getterPoint && cose?.point && !equalBytes(getterPoint, cose.point)) {
        return failed('bad-public-key', 'the public key from the browser and the one in the authenticator data disagree');
      }
      const point = getterPoint ?? cose?.point ?? null;
      if (!point || !(await isOnP256(point))) return failed('bad-public-key', 'not an uncompressed P-256 public key');
      publicKey = { algorithm: 'P-256', bytes: point };
    } else {
      // ML-DSA: the raw key from the COSE AKP key, checked by core; a browser's SPKI, when it gives one, must hold the same key.
      const raw = cose?.point ?? null;
      if (!raw || raw.length !== ML_DSA_PUBLIC_KEY_LENGTH[alg]) return failed('bad-public-key', `not an ML-DSA public key of algorithm ${alg}`);
      try {
        publicKey = passkeyPublicKey(algorithm, raw);
        if (spki && !equalBytes(passkeyPublicKeyFromSpki(spki, alg).bytes, raw)) {
          return failed('bad-public-key', 'the public key from the browser and the one in the authenticator data disagree');
        }
      } catch {
        return failed('bad-public-key', `not an ML-DSA public key of algorithm ${alg}`);
      }
    }

    const problem = this.check(authenticatorData, clientDataJSON, options.challenge, 'webauthn.create');
    if (problem) return problem;

    const ext = extensionResults(pkc);
    // Sign-in finds the wallet through a discoverable passkey only.
    if (ext.rk === false) return failed('not-supported', 'the passkey is not discoverable');
    return {
      ok: true,
      value: {
        credentialId,
        publicKey,
        discoverable: ext.rk,
        prfEnabled: ext.prfEnabled,
        prf: ext.prf,
        authenticatorData,
        clientDataJSON,
      },
    };
  }

  private async readAssertion(credential: Credential | null, options: GetAssertionOptions): Promise<CeremonyResult<PasskeyAssertion>> {
    const pkc = asPublicKeyCredential(credential);
    const response = pkc?.response;
    if (!pkc || !isAssertionResponse(response)) return failed('invalid-response', 'not a public key credential');
    const credentialId = bytesOf(pkc.rawId);
    const authenticatorData = bytesOf(response.authenticatorData);
    const clientDataJSON = bytesOf(response.clientDataJSON);
    const signature = bytesOf(response.signature);
    if (!credentialId || !authenticatorData || !clientDataJSON || !signature) {
      return failed(
        'invalid-response',
        `rawId ${shapeOf(pkc.rawId)}, authenticatorData ${shapeOf(response.authenticatorData)}, clientDataJSON ${shapeOf(response.clientDataJSON)}, signature ${shapeOf(response.signature)}`,
      );
    }
    // Some password managers ignore allowCredentials: only a passkey asked for may answer.
    const asked = options.credentialIds ?? [];
    if (asked.length > 0 && !asked.some((id) => equalBytes(id, credentialId))) return failed('invalid-response', 'a passkey that was not asked for answered');
    const problem = this.check(authenticatorData, clientDataJSON, options.challenge, 'webauthn.get');
    if (problem) return problem;
    const ext = extensionResults(pkc);
    if (!ext.prf) return { ok: false, reason: 'prf-unavailable', detail: ext.prfShape };
    return {
      ok: true,
      value: {
        credentialId,
        authenticatorData,
        clientDataJSON,
        signature,
        userHandle: bytesOf(response.userHandle),
        prf: ext.prf,
      },
    };
  }

  /** The checks the chain makes plus origin and RP ID, which it does not (spec section 10). */
  private check(authenticatorData: Uint8Array, clientDataJSON: Uint8Array, challenge: Uint8Array, type: 'webauthn.get' | 'webauthn.create'): CeremonyResult<never> | null {
    const result = checkAssertion({ authenticatorData, clientDataJSON, challenge, origin: this.relyingParty.origin, rpId: this.relyingParty.id, type });
    if (result.ok) return null;
    if (result.problems.includes('user-verified')) return failed('user-not-verified', 'the user was not verified');
    return failed('invalid-response', result.problems.join(', '));
  }
}

/** The browser refused the request for its algorithm ids (an id it does not know), not for anything the person did. */
function refusedAlgorithms(error: unknown): boolean {
  const name = isRecord(error) && typeof error.name === 'string' ? error.name : '';
  return name === 'NotSupportedError' || name === 'TypeError';
}

function failed(problem: PasskeyProblem, message: string): CeremonyResult<never> {
  return { ok: false, reason: 'failed', problem, message };
}

/** Maps how WebAuthn ends into the three outcomes callers distinguish. */
async function settle<T>(pending: Promise<Credential | null>, read: (credential: Credential | null) => Promise<CeremonyResult<T>>): Promise<CeremonyResult<T>> {
  let credential: Credential | null;
  try {
    credential = await pending;
  } catch (error) {
    // Read by name, not instanceof: an extension's error may come from another realm.
    const name = isRecord(error) && typeof error.name === 'string' ? error.name : '';
    const message = isRecord(error) && typeof error.message === 'string' ? error.message : String(error);
    switch (name) {
      case 'NotAllowedError':
      case 'AbortError':
        return { ok: false, reason: 'cancelled' };
      case 'InvalidStateError':
        return failed('exists', message);
      case 'NotSupportedError':
        return failed('not-supported', message);
      case 'SecurityError':
        return failed('security', message);
      default:
        return failed('unknown', message);
    }
  }
  if (credential === null) return { ok: false, reason: 'cancelled' };
  return read(credential);
}

function prfExtension(): AuthenticationExtensionsClientInputs {
  // Typed loosely by older DOM libraries; the shape is WebAuthn Level 3's.
  const prf: { eval: { first: ArrayBuffer } } = { eval: { first: buffer(PRF_SALT) } };
  return { prf } as AuthenticationExtensionsClientInputs;
}

interface ExtensionResults {
  rk: boolean | null;
  prfEnabled: boolean | null;
  prf: Uint8Array | null;
  /** For the development diagnostic: what prf.results.first was, never its bytes. */
  prfShape: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Reads credProps and PRF from getClientExtensionResults(), or from the
 * toJSON() form when that gives nothing, trusting nothing about their shape.
 */
function extensionResults(pkc: PublicKeyCredential): ExtensionResults {
  const out: ExtensionResults = { rk: null, prfEnabled: null, prf: null, prfShape: 'no extension results' };
  const direct: unknown = typeof pkc.getClientExtensionResults === 'function' ? call(() => pkc.getClientExtensionResults()) : null;
  const read = (results: unknown) => {
    if (!isRecord(results)) return;
    const credProps = results.credProps;
    if (out.rk === null && isRecord(credProps) && typeof credProps.rk === 'boolean') out.rk = credProps.rk;
    const prf = results.prf;
    if (!isRecord(prf)) return;
    if (out.prfEnabled === null && typeof prf.enabled === 'boolean') out.prfEnabled = prf.enabled;
    const values = prf.results;
    out.prfShape = isRecord(values) ? `prf.results.first ${shapeOf(values.first)}` : `prf.results ${shapeOf(values)}`;
    if (isRecord(values)) {
      out.prf = prfBytesOf(values.first);
      // Our copy is taken: the browser's buffer is zeroed where it can be written.
      if (out.prf) zeroSource(values.first);
    }
  };
  read(direct);
  if (out.prf === null) {
    const json: unknown = typeof (pkc as { toJSON?: unknown }).toJSON === 'function' ? call(() => (pkc as unknown as { toJSON: () => unknown }).toJSON()) : null;
    if (isRecord(json)) read(json.clientExtensionResults);
  }
  return out;
}

/** Zeroes a buffer or view handed back by the browser, if it lets us; anything else is left alone. */
function zeroSource(value: unknown): void {
  try {
    if (ArrayBuffer.isView(value)) new Uint8Array(value.buffer, value.byteOffset, value.byteLength).fill(0);
    else if (Object.prototype.toString.call(value) === '[object ArrayBuffer]') new Uint8Array(value as ArrayBuffer).fill(0);
    else if (Array.isArray(value)) value.fill(0);
  } catch {
    // Detached, frozen or from another realm: nothing more to do.
  }
}

/** A call into an object the page did not make: anything thrown reads as nothing. */
function call<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function asPublicKeyCredential(credential: Credential | null): PublicKeyCredential | null {
  if (!isRecord(credential) || credential.type !== 'public-key' || !('rawId' in credential) || !('response' in credential)) return null;
  return credential as unknown as PublicKeyCredential;
}

function isAttestationResponse(value: unknown): value is AuthenticatorAttestationResponse {
  return isRecord(value) && 'clientDataJSON' in value && ('attestationObject' in value || typeof value.getAuthenticatorData === 'function');
}

function isAssertionResponse(value: unknown): value is AuthenticatorAssertionResponse {
  return isRecord(value) && 'authenticatorData' in value && 'signature' in value && 'clientDataJSON' in value;
}

/** A fresh ArrayBuffer with exactly these bytes (WebAuthn takes BufferSource). */
function buffer(bytes: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(bytes.length);
  new Uint8Array(out).set(bytes);
  return out;
}

// ---------- Debug log ----------

/** Notes in the entry how the browser answered, by the time it answered; passes the answer on unchanged. */
function watch(entry: CeremonyEntry | null, started: number, pending: Promise<Credential | null>, kind: CeremonyKind): Promise<Credential | null> {
  if (!entry) return pending;
  return pending.then(
    (credential) => {
      entry.ms = Math.round(now() - started);
      if (credential !== null) entry.returned = describeCredential(credential, kind);
      return credential;
    },
    (error: unknown) => {
      entry.ms = Math.round(now() - started);
      entry.error = {
        name: isRecord(error) && typeof error.name === 'string' ? error.name : typeof error,
        message: isRecord(error) && typeof error.message === 'string' ? error.message : '',
      };
      throw error;
    },
  );
}

/** Ends the entry with the outcome the caller sees. */
function finish<T>(entry: CeremonyEntry | null, result: Promise<CeremonyResult<T>>): Promise<CeremonyResult<T>> {
  if (!entry) return result;
  return result.then((r) => {
    endCeremony(
      entry,
      r.ok ? 'ok' : r.reason === 'failed' ? `failed ${r.problem}: ${r.message}` : r.reason === 'prf-unavailable' ? `prf-unavailable${r.detail ? ` (${r.detail})` : ''}` : r.reason,
    );
    return r;
  });
}

function prfCameBack(pkc: PublicKeyCredential): boolean {
  const ext: unknown = typeof pkc.getClientExtensionResults === 'function' ? call(() => pkc.getClientExtensionResults()) : null;
  const prf = isRecord(ext) ? ext.prf : null;
  return isRecord(prf) && isRecord(prf.results) && prf.results.first !== undefined && prf.results.first !== null;
}

/** What came back, by shape and flag: never the bytes of anything secret. Read before the PRF output is taken and zeroed. */
function describeCredential(credential: Credential, kind: CeremonyKind): ReturnedCredential {
  const pkc = asPublicKeyCredential(credential);
  if (!pkc) return { id: 'not a public key credential', attachment: 'unsaid', flags: 'unknown', prf: 'unknown' };
  const ext: unknown = typeof pkc.getClientExtensionResults === 'function' ? call(() => pkc.getClientExtensionResults()) : null;
  const prf = isRecord(ext) ? ext.prf : undefined;
  const prfShape = !isRecord(prf) ? 'none' : isRecord(prf.results) ? `results.first ${shapeOf(prf.results.first)}` : `results ${shapeOf(prf.results)}`;
  const attachment = typeof pkc.authenticatorAttachment === 'string' ? pkc.authenticatorAttachment : 'unsaid';
  const out: ReturnedCredential = { id: shortId(bytesOf(pkc.rawId)), attachment, flags: 'unknown', prf: prfShape };
  const response: unknown = pkc.response;
  if (kind === 'get' && isAssertionResponse(response)) {
    out.flags = flagsOf(bytesOf(response.authenticatorData));
    out.signatureLength = bytesOf(response.signature)?.length ?? 0;
    out.userHandle = (bytesOf(response.userHandle)?.length ?? 0) > 0;
  } else if (kind === 'create' && isAttestationResponse(response)) {
    const fromGetter = typeof response.getAuthenticatorData === 'function' ? bytesOf(call(() => response.getAuthenticatorData())) : null;
    const authenticatorData = fromGetter && fromGetter.length > 0 ? fromGetter : authDataOfAttestation(bytesOf(response.attestationObject));
    out.flags = flagsOf(authenticatorData);
    const alg = typeof response.getPublicKeyAlgorithm === 'function' ? call(() => response.getPublicKeyAlgorithm()) : null;
    out.algorithm = typeof alg === 'number' ? alg : authenticatorData ? (coseKeyOfAuthData(authenticatorData)?.alg ?? null) : null;
    out.prfEnabled = isRecord(prf) && typeof prf.enabled === 'boolean' ? prf.enabled : null;
  }
  return out;
}
