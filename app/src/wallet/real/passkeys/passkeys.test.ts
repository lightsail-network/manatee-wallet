import { describe, expect, it, vi } from 'vitest';
import {
  buildUserId,
  checkAssertion,
  deriveFeeKeyPair,
  derSignatureToCompact,
  encodeAccountAddress,
  parseUserId,
  verifyPasskeySignature,
} from '@manatee/core';
import { BrowserPasskeyProvider, type PublicKeyCredentialStatics } from './BrowserPasskeyProvider';
import { SoftPasskeyProvider } from './SoftPasskeyProvider';
import { p256SpkiFromPoint } from './publicKey';
import type { PasskeyAssertion, RelyingParty } from './PasskeyProvider';
import { toBase64Url } from '../../../lib/base64url';
import { bytesOf, prfBytesOf, shapeOf } from './responseShapes';

const RP: RelyingParty = { id: 'localhost', name: 'Manatee Wallet', origin: 'http://localhost:5173' };
const CONTRACT_ID = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const challenge = (fill: number) => new Uint8Array(32).fill(fill);
const bytes = (text: string) => new TextEncoder().encode(text);

function verify(publicKey: Uint8Array, assertion: PasskeyAssertion, digest: Uint8Array): boolean {
  const check = checkAssertion({ ...assertion, challenge: digest, origin: RP.origin, rpId: RP.id });
  return check.ok && verifyPasskeySignature(publicKey, assertion.authenticatorData, assertion.clientDataJSON, derSignatureToCompact(assertion.signature));
}

describe('SoftPasskeyProvider', () => {
  it('creates a passkey whose assertions verify, with the same PRF output every time', async () => {
    const device = new SoftPasskeyProvider({ relyingParty: RP, seed: bytes('device A') });
    const userId = buildUserId(CONTRACT_ID, new Uint8Array(8).fill(9));
    const created = await device.create({ userId, userName: 'Manatee Wallet', challenge: challenge(1) });
    if (!created.ok) throw new Error(created.reason);
    expect(created.value.publicKey).toMatchObject({ algorithm: 'P-256', bytes: expect.any(Uint8Array) });
    expect(created.value.publicKey.bytes).toHaveLength(65);
    expect(created.value.discoverable).toBe(true);

    const first = await device.get({ challenge: challenge(2), credentialIds: [created.value.credentialId] });
    const second = await device.get({ challenge: challenge(3) });
    if (!first.ok || !second.ok) throw new Error('assertion failed');
    expect(verify(created.value.publicKey.bytes, first.value, challenge(2))).toBe(true);
    expect(verify(created.value.publicKey.bytes, second.value, challenge(3))).toBe(true);
    expect(first.value.prf).toEqual(second.value.prf);
    expect(first.value.prf).toEqual(created.value.prf);
    expect(parseUserId(second.value.userHandle ?? new Uint8Array()).contractId).toEqual(CONTRACT_ID);

    // The fee key comes out the same from either assertion (spec section 3).
    const fee = deriveFeeKeyPair(first.value.prf, CONTRACT_ID);
    expect(encodeAccountAddress(deriveFeeKeyPair(second.value.prf, CONTRACT_ID).publicKey)).toBe(encodeAccountAddress(fee.publicKey));
  });

  it('is deterministic, and a second device does not hold the first one’s passkeys', async () => {
    const a1 = new SoftPasskeyProvider({ relyingParty: RP, seed: bytes('A') });
    const a2 = new SoftPasskeyProvider({ relyingParty: RP, seed: bytes('A') });
    const b = new SoftPasskeyProvider({ relyingParty: RP, seed: bytes('B') });
    const options = { userId: buildUserId(CONTRACT_ID), userName: 'x', challenge: challenge(1) };
    const [x, y, z] = await Promise.all([a1.create(options), a2.create(options), b.create(options)]);
    if (!x.ok || !y.ok || !z.ok) throw new Error('create failed');
    expect(x.value.publicKey).toEqual(y.value.publicKey);
    expect(x.value.publicKey).not.toEqual(z.value.publicKey);
    expect(await b.get({ challenge: challenge(2), credentialIds: [x.value.credentialId] })).toEqual({ ok: false, reason: 'cancelled' });
  });

  it('models cancelling, a missing PRF, excluded passkeys and signalling', async () => {
    const none = new SoftPasskeyProvider({ relyingParty: RP, seed: bytes('n'), prf: 'none' });
    const made = await none.create({ userId: buildUserId(CONTRACT_ID), userName: 'x', challenge: challenge(1) });
    if (!made.ok) throw new Error('create failed');
    expect(made.value.prf).toBeNull();
    expect(await none.get({ challenge: challenge(2) })).toEqual({ ok: false, reason: 'prf-unavailable' });
    none.cancelNext();
    expect(await none.get({ challenge: challenge(2) })).toEqual({ ok: false, reason: 'cancelled' });
    expect(await none.create({ userId: buildUserId(CONTRACT_ID), userName: 'x', challenge: challenge(1), excludeCredentialIds: [made.value.credentialId] })).toMatchObject({ reason: 'failed', problem: 'exists' });
    await none.signalUnknown(made.value.credentialId);
    expect(none.credentialIds()).toHaveLength(0);
    expect(none.signalled()).toEqual([made.value.credentialId]);
  });
});

/** A browser's navigator.credentials, answering with a software passkey. */
type PrfForm = 'buffer' | 'typed' | 'dataview' | 'base64url' | 'foreign' | 'json-only' | 'array' | 'indexed';

/** An ArrayBuffer made in another realm (a jsdom iframe's), as a password manager's extension may hand back. */
function foreignBuffer(bytes: Uint8Array): ArrayBuffer {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const Other = (frame.contentWindow as unknown as { ArrayBuffer: ArrayBufferConstructor }).ArrayBuffer;
  const out = new Other(bytes.length);
  new Uint8Array(out).set(bytes);
  frame.remove();
  return out;
}

function prfIn(form: PrfForm, prf: Uint8Array): unknown {
  switch (form) {
    case 'buffer':
    case 'json-only':
      return prf.slice().buffer;
    case 'typed':
      return prf.slice();
    case 'dataview':
      return new DataView(prf.slice().buffer);
    case 'base64url':
      return toBase64Url(prf);
    case 'foreign':
      return foreignBuffer(prf);
    case 'array':
      // What 1Password hands back.
      return Array.from(prf);
    case 'indexed':
      return JSON.parse(JSON.stringify(prf)) as unknown;
  }
}

/** CBOR of the COSE key of a P-256 point (kty 2, alg -7, crv 1, x, y). */
function coseKey(point: Uint8Array, alg = -7): Uint8Array {
  const algByte = alg === -7 ? 0x26 : 0x39;
  const algRest = alg === -7 ? [] : [0x01, 0x00]; // -257 (RS256)
  return Uint8Array.from([0xa5, 0x01, 0x02, 0x03, algByte, ...algRest, 0x20, 0x01, 0x21, 0x58, 0x20, ...point.slice(1, 33), 0x22, 0x58, 0x20, ...point.slice(33, 65)]);
}

/** Authenticator data with attested credential data: the header (AT set), an AAGUID, the credential ID, the COSE key. */
function attestedAuthData(header: Uint8Array, credentialId: Uint8Array, cose: Uint8Array): Uint8Array {
  const out = new Uint8Array(37 + 16 + 2 + credentialId.length + cose.length);
  out.set(header.slice(0, 37));
  out[32] = (out[32] ?? 0) | 0x40;
  out[53] = credentialId.length >> 8;
  out[54] = credentialId.length & 0xff;
  out.set(credentialId, 55);
  out.set(cose, 55 + credentialId.length);
  return out;
}

/** CBOR of { fmt: "none", attStmt: {}, authData }. */
function attestationObject(authData: Uint8Array): Uint8Array {
  const text = (t: string) => [0x60 + t.length, ...new TextEncoder().encode(t)];
  return Uint8Array.from([0xa3, ...text('fmt'), ...text('none'), ...text('attStmt'), 0xa0, ...text('authData'), 0x59, authData.length >> 8, authData.length & 0xff, ...authData]);
}

function fakeBrowser(
  options: {
    alg?: number;
    spki?: (point: Uint8Array) => Uint8Array;
    prfAtGet?: boolean;
    flags?: number;
    fail?: string;
    /** How the PRF result comes back from get(). */
    prfForm?: PrfForm;
    /** The response has no getPublicKey()/getPublicKeyAlgorithm(). */
    noGetters?: boolean;
    /** Nor getAuthenticatorData(): only the attestation object. */
    noAuthDataGetter?: boolean;
    /** The authenticator data carries the COSE key (of this point, if given). */
    cosePoint?: (point: Uint8Array) => Uint8Array;
    /** Every byte field of the response comes as a buffer from another realm. */
    foreignFields?: boolean;
    /** The rawId the browser reports instead of the real one. */
    rawId?: (id: Uint8Array) => Uint8Array;
    /** credProps.rk as reported. */
    rk?: boolean;
    /** getAuthenticatorData() hands back an empty buffer. */
    emptyAuthDataGetter?: boolean;
    /** The rejection is a plain object with a name, as from another realm. */
    plainError?: string;
    /** Sees the PRF result object as the browser hands it back. */
    onPrf?: (first: unknown) => void;
  } = {},
) {
  const soft = new SoftPasskeyProvider({ relyingParty: RP, seed: bytes('browser') });
  const calls: string[] = [];
  const reject = () => {
    if (options.plainError) return { name: options.plainError, message: 'from another realm' };
    if (!options.fail) return null;
    const error = new Error(options.fail);
    error.name = options.fail;
    return error;
  };
  const credentials = {
    create: vi.fn((init?: CredentialCreationOptions) => {
      calls.push('create');
      const error = reject();
      if (error) return Promise.reject(error);
      const pk = init?.publicKey;
      if (!pk) return Promise.reject(new Error('no publicKey'));
      return soft
        .create({ userId: new Uint8Array(pk.user.id as ArrayBuffer), userName: pk.user.name, challenge: new Uint8Array(pk.challenge as ArrayBuffer) })
        .then((made) => {
          if (!made.ok) throw new Error('soft create failed');
          let ad: Uint8Array = made.value.authenticatorData.slice();
          if (options.flags !== undefined) ad[32] = options.flags;
          const attested = options.cosePoint !== undefined || options.noGetters === true || options.emptyAuthDataGetter === true || options.rawId !== undefined;
          if (attested) ad = attestedAuthData(ad, made.value.credentialId, coseKey((options.cosePoint ?? ((p) => p))(made.value.publicKey.bytes), options.alg ?? -7));
          const response: Record<string, unknown> = {
            attestationObject: attested ? attestationObject(ad).buffer : new ArrayBuffer(0),
            clientDataJSON: made.value.clientDataJSON.buffer,
          };
          if (!options.noAuthDataGetter) response['getAuthenticatorData'] = () => (options.emptyAuthDataGetter ? new ArrayBuffer(0) : ad.buffer);
          if (!options.noGetters) {
            response['getPublicKey'] = () => (options.spki ?? p256SpkiFromPoint)(made.value.publicKey.bytes).buffer;
            response['getPublicKeyAlgorithm'] = () => options.alg ?? -7;
          }
          return {
            type: 'public-key',
            id: 'x',
            rawId: (options.rawId ? options.rawId(made.value.credentialId) : made.value.credentialId).buffer,
            response,
            getClientExtensionResults: () => ({ credProps: { rk: options.rk ?? true }, prf: { enabled: true } }),
          } as unknown as Credential;
        });
    }),
    get: vi.fn((init?: CredentialRequestOptions) => {
      calls.push('get');
      const error = reject();
      if (error) return Promise.reject(error);
      const pk = init?.publicKey;
      if (!pk) return Promise.reject(new Error('no publicKey'));
      return soft.get({ challenge: new Uint8Array(pk.challenge as ArrayBuffer) }).then((got) => {
        if (!got.ok) throw new Error('soft get failed');
        const field = (b: Uint8Array) => (options.foreignFields ? foreignBuffer(b) : b.slice().buffer);
        const form = options.prfForm ?? 'buffer';
        const first = prfIn(form, got.value.prf);
        options.onPrf?.(first);
        const results = options.prfAtGet === false ? { prf: {} } : { prf: { results: { first } } };
        return {
          type: 'public-key',
          id: 'x',
          rawId: field(got.value.credentialId),
          response: {
            authenticatorData: field(got.value.authenticatorData),
            clientDataJSON: field(got.value.clientDataJSON),
            signature: field(got.value.signature),
            userHandle: got.value.userHandle ? field(got.value.userHandle) : null,
          },
          getClientExtensionResults: () => (form === 'json-only' ? {} : results),
          toJSON: () => ({ clientExtensionResults: options.prfAtGet === false ? { prf: {} } : { prf: { results: { first: toBase64Url(got.value.prf) } } } }),
        } as unknown as Credential;
      });
    }),
  };
  return { credentials, calls };
}

describe('BrowserPasskeyProvider', () => {
  const userId = buildUserId(CONTRACT_ID);

  it('asks for ES256, a resident key, user verification, PRF and credProps, and checks what comes back', async () => {
    const { credentials } = fakeBrowser();
    const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials });
    const created = await provider.create({ userId, userName: 'Manatee Wallet', challenge: challenge(1) });
    if (!created.ok) throw new Error(JSON.stringify(created));
    const init = credentials.create.mock.calls[0]?.[0]?.publicKey;
    expect(init?.pubKeyCredParams).toEqual([{ type: 'public-key', alg: -7 }]);
    expect(init?.authenticatorSelection).toEqual({ residentKey: 'required', requireResidentKey: true, userVerification: 'required' });
    expect(init?.rp).toEqual({ id: 'localhost', name: 'Manatee Wallet' });
    const extensions = init?.extensions as { credProps?: boolean; prf?: { eval?: { first?: ArrayBuffer } } };
    expect(extensions.credProps).toBe(true);
    expect(new TextDecoder().decode(extensions.prf?.eval?.first)).toBe('manatee-wallet/prf/v1');
    expect(created.value.publicKey).toMatchObject({ algorithm: 'P-256', bytes: expect.any(Uint8Array) });
    expect(created.value.publicKey.bytes).toHaveLength(65);
    expect(created.value.discoverable).toBe(true);
    expect(created.value.prfEnabled).toBe(true);
    expect(created.value.prf).toBeNull();

    const got = await provider.get({ challenge: challenge(7) });
    if (!got.ok) throw new Error(JSON.stringify(got));
    expect(credentials.get.mock.calls[0]?.[0]?.publicKey?.userVerification).toBe('required');
    expect(verify(created.value.publicKey.bytes, got.value, challenge(7))).toBe(true);
    expect(got.value.prf).toHaveLength(32);
    expect(got.value.userHandle).toEqual(userId);
  });

  it('starts the ceremony before its first await, so a tap handler can call it', () => {
    const { credentials, calls } = fakeBrowser();
    const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials });
    void provider.create({ userId, userName: 'x', challenge: challenge(1) });
    expect(calls).toEqual(['create']);
    void provider.get({ challenge: challenge(2) });
    expect(calls).toEqual(['create', 'get']);
  });

  it('tells cancelled, PRF unavailable and other failures apart', async () => {
    const cancelled = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ fail: 'NotAllowedError' }).credentials });
    expect(await cancelled.get({ challenge: challenge(1) })).toEqual({ ok: false, reason: 'cancelled' });

    const browser = fakeBrowser({ prfAtGet: false });
    const noPrf = new BrowserPasskeyProvider({ relyingParty: RP, credentials: browser.credentials });
    await noPrf.create({ userId, userName: 'x', challenge: challenge(1) });
    expect(await noPrf.get({ challenge: challenge(2) })).toEqual({ ok: false, reason: 'prf-unavailable', detail: 'prf.results undefined' });

    const exists = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ fail: 'InvalidStateError' }).credentials });
    expect(await exists.create({ userId, userName: 'x', challenge: challenge(1) })).toMatchObject({ reason: 'failed', problem: 'exists' });

    const security = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ fail: 'SecurityError' }).credentials });
    expect(await security.get({ challenge: challenge(1) })).toMatchObject({ reason: 'failed', problem: 'security' });

    const none = new BrowserPasskeyProvider({ relyingParty: RP, credentials: undefined, publicKeyCredential: {} });
    Object.defineProperty(none, 'credentials', { value: undefined });
    expect(await none.get({ challenge: challenge(1) })).toMatchObject({ reason: 'failed', problem: 'not-supported' });
  });

  it('refuses keys that are not ES256 on the curve, and passkeys without user verification', async () => {
    const rsa = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ alg: -257 }).credentials });
    expect(await rsa.create({ userId, userName: 'x', challenge: challenge(1) })).toMatchObject({ problem: 'not-es256' });

    const offCurve = (point: Uint8Array) => {
      const bad = point.slice();
      bad[64] = (bad[64] ?? 0) ^ 1;
      return p256SpkiFromPoint(bad);
    };
    const badKey = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ spki: offCurve }).credentials });
    expect(await badKey.create({ userId, userName: 'x', challenge: challenge(1) })).toMatchObject({ problem: 'bad-public-key' });

    const noUv = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ flags: 0x01 }).credentials });
    expect(await noUv.create({ userId, userName: 'x', challenge: challenge(1) })).toMatchObject({ problem: 'user-not-verified' });
  });

  it('refuses, and has the password manager forget, a passkey whose credential id is too long, not discoverable, or not the one in its authenticator data', async () => {
    const tooLong = (id: Uint8Array) => Uint8Array.from({ length: 190 }, (_, i) => id[i % id.length] ?? 0);
    for (const [options, problem] of [
      [{ rawId: tooLong }, 'not-supported'],
      [{ rk: false }, 'not-supported'],
      [{ rawId: (id: Uint8Array) => id.map((b) => b ^ 1) }, 'invalid-response'],
    ] as const) {
      const signal = vi.fn(async () => undefined);
      const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser(options).credentials, publicKeyCredential: { signalUnknownCredential: signal } });
      expect(await provider.create({ userId, userName: 'x', challenge: challenge(1) })).toMatchObject({ reason: 'failed', problem });
      expect(signal).toHaveBeenCalledTimes(1);
    }
  });

  it('reads the authenticator data from the attestation object when the getter gives an empty buffer', async () => {
    const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ emptyAuthDataGetter: true }).credentials });
    expect(await provider.create({ userId, userName: 'x', challenge: challenge(1) })).toMatchObject({ ok: true });
  });

  it('reads error names from another realm', async () => {
    const cancelled = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ plainError: 'NotAllowedError' }).credentials });
    expect(await cancelled.get({ challenge: challenge(1) })).toEqual({ ok: false, reason: 'cancelled' });
    const exists = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ plainError: 'InvalidStateError' }).credentials });
    expect(await exists.create({ userId, userName: 'x', challenge: challenge(1) })).toMatchObject({ reason: 'failed', problem: 'exists' });
  });

  it('refuses an assertion from a passkey that was not asked for', async () => {
    const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser().credentials });
    const made = await provider.create({ userId, userName: 'x', challenge: challenge(1) });
    if (!made.ok) throw new Error('not made');
    expect(await provider.get({ challenge: challenge(2), credentialIds: [made.value.credentialId] })).toMatchObject({ ok: true });
    expect(await provider.get({ challenge: challenge(3), credentialIds: [Uint8Array.from([9, 9, 9])] })).toMatchObject({ reason: 'failed', problem: 'invalid-response' });
  });

  it("tells the password manager the passkey's name where the browser can, and never fails", async () => {
    const signal = vi.fn(async () => undefined);
    const withSignal = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser().credentials, publicKeyCredential: { signalCurrentUserDetails: signal } });
    await withSignal.signalUserDetails(Uint8Array.from([0xfb, 0xff]), 'CDLV…JBFJ manatee#01');
    expect(signal).toHaveBeenCalledWith({ rpId: 'localhost', userId: '-_8', name: 'CDLV…JBFJ manatee#01', displayName: 'CDLV…JBFJ manatee#01' });
    const refusing = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser().credentials, publicKeyCredential: { signalCurrentUserDetails: () => Promise.reject(new Error('no')) } });
    await expect(refusing.signalUserDetails(Uint8Array.from([1]), 'x')).resolves.toBeUndefined();
    const without = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser().credentials, publicKeyCredential: {} });
    await expect(without.signalUserDetails(Uint8Array.from([1]), 'x')).resolves.toBeUndefined();
  });

  it('signals an unknown credential where the browser can, and does nothing where it cannot', async () => {
    const signal = vi.fn(async () => undefined);
    const withSignal = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser().credentials, publicKeyCredential: { signalUnknownCredential: signal } });
    await withSignal.signalUnknown(Uint8Array.from([0xfb, 0xff]));
    expect(signal).toHaveBeenCalledWith({ rpId: 'localhost', credentialId: '-_8' });

    const without = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser().credentials, publicKeyCredential: {} });
    await expect(without.signalUnknown(Uint8Array.from([1]))).resolves.toBeUndefined();
  });

  it('reads capabilities as a hint', async () => {
    const statics: PublicKeyCredentialStatics = { getClientCapabilities: async () => ({ 'extension:prf': true, userVerifyingPlatformAuthenticator: false }) };
    const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser().credentials, publicKeyCredential: statics });
    expect(await provider.capabilities()).toEqual({ webauthn: true, prf: true, userVerifyingPlatformAuthenticator: false });
    const older = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser().credentials, publicKeyCredential: {} });
    expect(await older.capabilities()).toEqual({ webauthn: true, prf: null, userVerifyingPlatformAuthenticator: null });
  });

  it('reads the PRF result in every form a password manager may hand back, and says what it saw when it cannot', async () => {
    for (const prfForm of ['buffer', 'typed', 'dataview', 'base64url', 'foreign', 'json-only', 'array', 'indexed'] as const) {
      const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ prfForm }).credentials });
      await provider.create({ userId, userName: 'x', challenge: challenge(1) });
      const got = await provider.get({ challenge: challenge(2) });
      if (!got.ok) throw new Error(`${prfForm}: ${JSON.stringify(got)}`);
      expect(got.value.prf, prfForm).toHaveLength(32);
    }
    expect(foreignBuffer(new Uint8Array(1)) instanceof ArrayBuffer).toBe(false);
    // Arrays that are not 32 byte values are no result.
    expect(prfBytesOf(Array.from({ length: 32 }, () => 256))).toBeNull();
    expect(prfBytesOf(Array.from({ length: 31 }, () => 1))).toBeNull();
    expect(shapeOf([1, 2, 3])).toBe('Array(3)');

    // A result of the wrong length is no result; the diagnostic says what it was, not the bytes.
    const short = fakeBrowser();
    const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials: short.credentials });
    await provider.create({ userId, userName: 'x', challenge: challenge(1) });
    const original = short.credentials.get.getMockImplementation();
    if (!original) throw new Error('no implementation');
    short.credentials.get.mockImplementationOnce(async (init?: CredentialRequestOptions) => {
      const real = await original(init);
      return { ...(real as object), getClientExtensionResults: () => ({ prf: { results: { first: new Uint8Array(16) } } }), toJSON: () => ({}) } as unknown as Credential;
    });
    expect(await provider.get({ challenge: challenge(2) })).toMatchObject({ reason: 'prf-unavailable', detail: 'prf.results.first Uint8Array(16)' });
  });

  it('reads every byte field of an assertion made in another realm', async () => {
    const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ foreignFields: true, prfForm: 'foreign' }).credentials });
    const created = await provider.create({ userId, userName: 'x', challenge: challenge(1) });
    if (!created.ok) throw new Error(JSON.stringify(created));
    const got = await provider.get({ challenge: challenge(7) });
    if (!got.ok) throw new Error(JSON.stringify(got));
    expect(verify(created.value.publicKey.bytes, got.value, challenge(7))).toBe(true);
    expect(got.value.userHandle).toEqual(userId);
  });

  it('reads the public key from the authenticator data when the browser gives no getters, and cross-checks it when it does', async () => {
    const soft = new SoftPasskeyProvider({ relyingParty: RP, seed: bytes('browser') });
    const expected = await soft.create({ userId, userName: 'x', challenge: challenge(1) });
    if (!expected.ok) throw new Error('soft create failed');

    const noGetters = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ noGetters: true }).credentials });
    const fromCose = await noGetters.create({ userId, userName: 'x', challenge: challenge(1) });
    if (!fromCose.ok) throw new Error(JSON.stringify(fromCose));
    expect(fromCose.value.publicKey).toEqual(expected.value.publicKey);

    // Nor getAuthenticatorData(): the authenticator data comes out of the attestation object.
    const onlyAttestation = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ noGetters: true, noAuthDataGetter: true }).credentials });
    const fromAttestation = await onlyAttestation.create({ userId, userName: 'x', challenge: challenge(1) });
    if (!fromAttestation.ok) throw new Error(JSON.stringify(fromAttestation));
    expect(fromAttestation.value.publicKey).toEqual(expected.value.publicKey);

    // Both present and in agreement: fine. Both present and different: refused.
    const agree = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ cosePoint: (p) => p }).credentials });
    expect(await agree.create({ userId, userName: 'x', challenge: challenge(1) })).toMatchObject({ ok: true });
    const other = await new SoftPasskeyProvider({ relyingParty: RP, seed: bytes('someone else') }).create({ userId, userName: 'x', challenge: challenge(1) });
    if (!other.ok) throw new Error('soft create failed');
    const disagree = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ cosePoint: () => other.value.publicKey.bytes }).credentials });
    expect(await disagree.create({ userId, userName: 'x', challenge: challenge(1) })).toMatchObject({ reason: 'failed', problem: 'bad-public-key' });

    // A COSE key of another algorithm, without getters: not ES256.
    const rsa = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ noGetters: true, alg: -257 }).credentials });
    expect(await rsa.create({ userId, userName: 'x', challenge: challenge(1) })).toMatchObject({ problem: 'not-es256' });

    // Neither getters nor a key in the authenticator data: not supported, and it says so.
    const nothing = fakeBrowser();
    nothing.credentials.create.mockImplementationOnce(async () => ({
      type: 'public-key',
      id: 'x',
      rawId: new Uint8Array(16).buffer,
      response: { clientDataJSON: new ArrayBuffer(8), getAuthenticatorData: () => new Uint8Array(37).buffer },
      getClientExtensionResults: () => ({}),
    }) as unknown as Credential);
    const none = new BrowserPasskeyProvider({ relyingParty: RP, credentials: nothing.credentials });
    expect(await none.create({ userId, userName: 'x', challenge: challenge(1) })).toMatchObject({ problem: 'not-supported', message: 'no public key in the response (getters missing, COSE key missing)' });
  });
});

describe("the browser's copy of the PRF output", () => {
  it('is zeroed once read, where it can be written', async () => {
    let handed: unknown = null;
    const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ onPrf: (first) => (handed = first) }).credentials });
    await provider.create({ userId: buildUserId(CONTRACT_ID), userName: 'x', challenge: challenge(1) });
    const got = await provider.get({ challenge: challenge(2) });
    expect(got.ok && got.value.prf.some((b) => b !== 0)).toBe(true);
    expect(new Uint8Array(handed as ArrayBuffer).every((b) => b === 0)).toBe(true);
  });

  it('is zeroed when it comes as a plain array of numbers (as some extensions give it)', async () => {
    let handed: unknown = null;
    const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials: fakeBrowser({ prfForm: 'array', onPrf: (first) => (handed = first) }).credentials });
    await provider.create({ userId: buildUserId(CONTRACT_ID), userName: 'x', challenge: challenge(1) });
    const got = await provider.get({ challenge: challenge(2) });
    expect(got.ok && got.value.prf.some((b) => b !== 0)).toBe(true);
    expect(Array.isArray(handed) && (handed as number[]).every((b) => b === 0)).toBe(true);
  });
});

describe('bytesOf', () => {
  it('reads nothing, rather than throwing, from a view on a detached buffer', () => {
    const buffer = new ArrayBuffer(4);
    const view = new Uint8Array(buffer);
    structuredClone(buffer, { transfer: [buffer] });
    expect(bytesOf(view)).toBeNull();
  });
});

describe('ML-DSA passkeys (RFC 9964)', () => {
  const userId = buildUserId(CONTRACT_ID);
  const PUB_LENGTH = { [-48]: 1312, [-49]: 1952, [-50]: 2592 } as const;

  /** CBOR byte string header for a length up to 65535. */
  const bstr = (n: number) => (n < 24 ? [0x40 + n] : n < 256 ? [0x58, n] : [0x59, n >> 8, n & 0xff]);
  /** A COSE AKP key: { 1: 7, 3: alg, -1: pub }, with any extra entries appended. */
  function akp(alg: number, pub: Uint8Array, extra: number[] = []): Uint8Array {
    const algByte = 0x20 + (-1 - alg) <= 0x37 ? [0x20 + (-1 - alg)] : [0x38, -1 - alg];
    const count = 3 + (extra.length ? 1 : 0);
    return Uint8Array.from([0xa0 + count, 0x01, 0x07, 0x03, ...algByte, 0x20, ...bstr(pub.length), ...pub, ...extra]);
  }

  /** A browser whose password manager makes an ML-DSA key of `alg` (offered or not). */
  function mlDsaBrowser(alg: -48 | -49 | -50, options: { pub?: Uint8Array; cose?: (pub: Uint8Array) => Uint8Array; refuseIdsFirst?: boolean; credentialId?: Uint8Array } = {}) {
    const soft = new SoftPasskeyProvider({ relyingParty: RP, seed: bytes('ml-dsa browser') });
    const offers: number[][] = [];
    const credentials = {
      create: vi.fn((init?: CredentialCreationOptions) => {
        const pk = init?.publicKey;
        if (!pk) return Promise.reject(new Error('no publicKey'));
        const algs = pk.pubKeyCredParams.map((p) => p.alg);
        offers.push(algs);
        if (options.refuseIdsFirst && algs.length > 1) return Promise.reject(Object.assign(new Error('unknown algorithm'), { name: 'NotSupportedError' }));
        return soft.create({ userId: new Uint8Array(pk.user.id as ArrayBuffer), userName: pk.user.name, challenge: new Uint8Array(pk.challenge as ArrayBuffer) }).then((made) => {
          if (!made.ok) throw new Error('soft create failed');
          const useMlDsa = algs.includes(alg);
          const pub = options.pub ?? Uint8Array.from({ length: PUB_LENGTH[alg] }, (_, i) => i & 0xff);
          const cose = useMlDsa ? (options.cose ?? ((p) => akp(alg, p)))(pub) : coseKey(made.value.publicKey.bytes);
          const credentialId = options.credentialId ?? made.value.credentialId;
          const ad = attestedAuthData(made.value.authenticatorData, credentialId, cose);
          return {
            type: 'public-key',
            id: 'x',
            rawId: credentialId.slice().buffer,
            response: { attestationObject: attestationObject(ad).buffer, clientDataJSON: made.value.clientDataJSON.buffer, getAuthenticatorData: () => ad.buffer },
            getClientExtensionResults: () => ({ credProps: { rk: true }, prf: { enabled: true } }),
          } as unknown as Credential;
        });
      }),
      get: vi.fn(() => Promise.reject(new Error('not used'))),
    };
    return { credentials, offers };
  }

  it('takes an ML-DSA passkey credential id of up to 189 bytes (P-256: 159)', async () => {
    const make = (length: number, algorithms: number[]) =>
      new BrowserPasskeyProvider({ relyingParty: RP, credentials: mlDsaBrowser(-50, { credentialId: new Uint8Array(length).fill(9) }).credentials, algorithms }).create({ userId, userName: 'x', challenge: challenge(1) });
    expect(await make(189, [-50, -7])).toMatchObject({ ok: true, value: { publicKey: { algorithm: 'ML-DSA-87' } } });
    expect(await make(190, [-50, -7])).toMatchObject({ ok: false, reason: 'failed', problem: 'not-supported' });
    // The browser made a P-256 passkey (only ES256 offered).
    expect(await make(159, [-7])).toMatchObject({ ok: true, value: { publicKey: { algorithm: 'P-256' } } });
    expect(await make(160, [-7])).toMatchObject({ ok: false, reason: 'failed', problem: 'not-supported' });
  });

  it('offers ML-DSA-87, -65 and -44 before ES256 only where asked, and reads the raw key of the one made', async () => {
    for (const alg of [-50, -49, -48] as const) {
      const browser = mlDsaBrowser(alg);
      const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials: browser.credentials, algorithms: [-50, -49, -48, -7] });
      const made = await provider.create({ userId, userName: 'x', challenge: challenge(1) });
      if (!made.ok) throw new Error(JSON.stringify(made));
      expect(browser.offers[0]).toEqual([-50, -49, -48, -7]);
      expect(made.value.publicKey.algorithm).toBe(({ '-50': 'ML-DSA-87', '-49': 'ML-DSA-65', '-48': 'ML-DSA-44' } as const)[alg]);
      expect(made.value.publicKey.bytes).toHaveLength(PUB_LENGTH[alg]);
    }
    // By default (testnet, mainnet): ES256 alone, so an ML-DSA password manager makes a P-256 passkey.
    const browser = mlDsaBrowser(-50);
    const plain = new BrowserPasskeyProvider({ relyingParty: RP, credentials: browser.credentials });
    const made = await plain.create({ userId, userName: 'x', challenge: challenge(1) });
    expect(browser.offers[0]).toEqual([-7]);
    expect(made).toMatchObject({ ok: true, value: { publicKey: { algorithm: 'P-256' } } });
  });

  it('asks for ML-DSA-87 alone when the person chose it, and never takes a P-256 key in its place', async () => {
    const browser = mlDsaBrowser(-50);
    const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials: browser.credentials });
    const made = await provider.create({ userId, userName: 'x', challenge: challenge(1), algorithms: [-50] });
    expect(browser.offers).toEqual([[-50]]);
    expect(made).toMatchObject({ ok: true, value: { publicKey: { algorithm: 'ML-DSA-87' } } });
    // A password manager without ML-DSA-87 that makes a P-256 key anyway: refused, and not asked again with ES256.
    const p256Only = mlDsaBrowser(-49);
    const refused = await new BrowserPasskeyProvider({ relyingParty: RP, credentials: p256Only.credentials }).create({ userId, userName: 'x', challenge: challenge(1), algorithms: [-50] });
    expect(refused).toMatchObject({ ok: false, reason: 'failed' });
    expect(p256Only.offers).toEqual([[-50]]);
  });

  it('asks again with ES256 alone when the browser refuses the ids it does not know', async () => {
    const browser = mlDsaBrowser(-50, { refuseIdsFirst: true });
    const provider = new BrowserPasskeyProvider({ relyingParty: RP, credentials: browser.credentials, algorithms: [-50, -49, -48, -7] });
    expect(await provider.create({ userId, userName: 'x', challenge: challenge(1) })).toMatchObject({ ok: true, value: { publicKey: { algorithm: 'P-256' } } });
    expect(browser.offers).toEqual([[-50, -49, -48, -7], [-7]]);
  });

  it('refuses an algorithm that was not offered, a key of the wrong length, another key type and labels given twice', async () => {
    const offered = (algorithms: (-7 | -48 | -49 | -50)[], browser: ReturnType<typeof mlDsaBrowser>) =>
      new BrowserPasskeyProvider({ relyingParty: RP, credentials: browser.credentials, algorithms }).create({ userId, userName: 'x', challenge: challenge(1) });
    // -65 made, though only -87 and ES256 were offered.
    const notOffered = mlDsaBrowser(-49);
    notOffered.credentials.create.mockImplementationOnce(((init?: CredentialCreationOptions) => {
      const pk = init?.publicKey;
      if (pk) pk.pubKeyCredParams = [{ type: 'public-key', alg: -49 }];
      return mlDsaBrowser(-49).credentials.create(init);
    }) as never);
    expect(await offered([-50, -7], notOffered)).toMatchObject({ reason: 'failed' });
    expect(await offered([-50, -7], mlDsaBrowser(-50, { pub: new Uint8Array(2591) }))).toMatchObject({ reason: 'failed', problem: 'bad-public-key' });
    // kty 1 instead of AKP.
    expect(await offered([-50, -7], mlDsaBrowser(-50, { cose: (p) => akp(-50, p).map((b, i) => (i === 2 ? 0x01 : b)) }))).toMatchObject({ reason: 'failed', problem: 'bad-public-key' });
    // A fourth entry repeating label 3.
    expect(await offered([-50, -7], mlDsaBrowser(-50, { cose: (p) => akp(-50, p, [0x03, 0x26]) }))).toMatchObject({ reason: 'failed' });
  });
});
