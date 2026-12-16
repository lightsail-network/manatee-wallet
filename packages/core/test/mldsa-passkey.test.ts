/** Passkeys whose own key is ML-DSA (RFC 9964): keys, COSE, key_data, rules, sig_data, batches, add requests. */
import { readFileSync } from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlnopad } from '@scure/base';
import { describe, expect, it } from 'vitest';
import {
  type ContextRule,
  type KnownVerifiers,
  type PasskeyPublicKeys,
  ManateeError,
  PAIRING,
  accountView,
  addPasskeyOps,
  addRequestChallenge,
  buildAddRequest,
  buildPasskeyKeyData,
  classifyRule,
  concatBytes,
  createWalletOps,
  decodeScVal,
  ed25519KeyPairFromSeed,
  encodeContractAddress,
  expectStruct,
  isMlDsaPasskeyKey,
  makePairingCode,
  mlDsaPasskeySigData,
  parseAddRequest,
  parseMlDsaPasskeyKeyData,
  parsePairingCode,
  passkeyAlgorithmOfCose,
  passkeyAssertionSigData,
  passkeyFromAuthenticatorData,
  passkeyPublicKey,
  passkeyPublicKeyFromCose,
  passkeyPublicKeyFromSpki,
  passkeyPublicKeySpki,
  protectionOffStep1Ops,
  protectionOnStep1Ops,
  registerPasskeyKeyOp,
  ruleProtection,
  rulesForCredential,
  verifyAddRequest,
  verifyMlDsaPasskeySignature,
  verifyPasskeyAssertion,
} from '../src/index.ts';
import { SOFT_ORIGIN, SOFT_RP_ID, SoftAuthenticator, SoftMlDsaAuthenticator } from '../testing/soft-authenticator.ts';

const fill = (n: number, b: number) => new Uint8Array(n).fill(b);
const b64u = (s: string) => base64urlnopad.decode(s);

const fixture = JSON.parse(
  readFileSync(new URL('../../../contracts/webauthn-mldsa-verifier/fixtures/1password-ml-dsa-87.json', import.meta.url), 'utf8'),
) as { publicKey: string; authenticatorData: string; clientDataJSON: string; signature: string; credentialId: string };

const contracts = {
  p256Verifier: encodeContractAddress(fill(32, 1)),
  mlDsaVerifier: encodeContractAddress(fill(32, 2)),
  recoveryIndex: encodeContractAddress(fill(32, 3)),
  mlDsaPasskeyVerifier: encodeContractAddress(fill(32, 4)),
  keyRegistry: encodeContractAddress(fill(32, 5)),
};
const verifiers: KnownVerifiers = { p256: contracts.p256Verifier, mlDsa: contracts.mlDsaVerifier, mlDsaPasskey: contracts.mlDsaPasskeyVerifier };

const soft = (param?: 'ML-DSA-44' | 'ML-DSA-65' | 'ML-DSA-87') =>
  new SoftMlDsaAuthenticator({ seed: fill(32, 9), credentialId: fill(20, 0xc1), ...(param ? { param } : {}) });
const feePublicKey = fill(32, 0xee);

describe('a real ML-DSA-87 passkey (1Password)', () => {
  const key = passkeyPublicKey('ML-DSA-87', b64u(fixture.publicKey));
  const assertion = { authenticatorData: b64u(fixture.authenticatorData), clientDataJSON: b64u(fixture.clientDataJSON), signature: b64u(fixture.signature) };

  it('verifies its assertion, and nothing changed', () => {
    expect(verifyPasskeyAssertion(key, assertion)).toBe(true);
    expect(verifyMlDsaPasskeySignature('ML-DSA-87', key.bytes, assertion.authenticatorData, assertion.clientDataJSON, assertion.signature)).toBe(true);
    const cd = assertion.clientDataJSON.slice();
    cd[cd.length - 2]! ^= 1;
    expect(verifyPasskeyAssertion(key, { ...assertion, clientDataJSON: cd })).toBe(false);
    // The wallet's context ("manatee-wallet/v1") is not what a passkey signs with: wrong parameter set or length fails too.
    expect(verifyMlDsaPasskeySignature('ML-DSA-65', key.bytes, assertion.authenticatorData, assertion.clientDataJSON, assertion.signature)).toBe(false);
  });

  it('makes the sig_data struct of section 10', () => {
    const sig = passkeyAssertionSigData(key, assertion);
    const s = expectStruct(decodeScVal(sig), ['authenticator_data', 'client_data', 'public_key', 'signature'] as const, 'sig');
    expect(s.public_key).toEqual({ type: 'bytes', value: key.bytes });
    expect(s.signature).toEqual({ type: 'bytes', value: assertion.signature });
    expect(() => mlDsaPasskeySigData({ publicKey: key, ...assertion, signature: assertion.signature.subarray(1) })).toThrow(ManateeError);
    expect(() => mlDsaPasskeySigData({ publicKey: { algorithm: 'P-256', bytes: fill(65, 4) }, ...assertion })).toThrow(ManateeError);
  });

  it('round-trips through SubjectPublicKeyInfo with a 22-byte prefix', () => {
    const spki = passkeyPublicKeySpki(key);
    expect(spki.length).toBe(22 + 2592);
    expect(passkeyPublicKeyFromSpki(spki, -50)).toEqual(key);
    expect(() => passkeyPublicKeyFromSpki(spki, -49)).toThrow(ManateeError);
    expect(() => passkeyPublicKeyFromSpki(spki.subarray(1), -50)).toThrow(ManateeError);
  });
});

describe('keys and COSE', () => {
  it('knows the COSE algorithms it offers', () => {
    expect([-50, -49, -48, -7].map(passkeyAlgorithmOfCose)).toEqual(['ML-DSA-87', 'ML-DSA-65', 'ML-DSA-44', 'P-256']);
    expect(passkeyAlgorithmOfCose(-8)).toBeNull();
    expect(passkeyAlgorithmOfCose(-257)).toBeNull();
  });

  it('checks a key against its algorithm', () => {
    expect(() => passkeyPublicKey('ML-DSA-87', fill(1952, 1))).toThrow(ManateeError);
    expect(passkeyPublicKey('ML-DSA-65', fill(1952, 1)).algorithm).toBe('ML-DSA-65');
    expect(() => passkeyPublicKey('P-256', fill(65, 4))).toThrow(ManateeError);
    expect(isMlDsaPasskeyKey(soft().key)).toBe(true);
  });

  it('reads AKP and EC2 COSE keys, and a registration', () => {
    for (const param of ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'] as const) {
      const a = soft(param);
      expect(passkeyPublicKeyFromCose(a.coseKey())).toEqual(a.key);
      expect(passkeyFromAuthenticatorData(a.registrationAuthenticatorData())).toEqual({ credentialId: a.credentialId, publicKey: a.key });
    }
    const p = new SoftAuthenticator({ secretKey: fill(32, 7), credentialId: fill(16, 1) });
    expect(passkeyPublicKeyFromCose(p.coseKey())).toEqual(p.key);
    expect(passkeyFromAuthenticatorData(p.registrationAuthenticatorData()).publicKey).toEqual(p.key);
  });

  const cbor = (...parts: number[][]) => new Uint8Array(parts.flat());
  const pub87 = soft().publicKey;
  const pubItem = [0x59, pub87.length >> 8, pub87.length & 0xff, ...pub87];

  it('refuses a COSE key that is not exactly an AKP key of the wallet', () => {
    const good = cbor([0xa3, 0x01, 0x07, 0x03, 0x38, 0x31, 0x20], pubItem);
    expect(passkeyPublicKeyFromCose(good).algorithm).toBe('ML-DSA-87');
    // Repeated label.
    expect(() => passkeyPublicKeyFromCose(cbor([0xa4, 0x01, 0x07, 0x03, 0x38, 0x31, 0x20], pubItem, [0x01, 0x07]))).toThrow(/twice/);
    // A private key (-2) in the map.
    expect(() => passkeyPublicKeyFromCose(cbor([0xa4, 0x01, 0x07, 0x03, 0x38, 0x31, 0x20], pubItem, [0x21, 0x41, 0x00]))).toThrow(/private/);
    // pub of another length for the algorithm (-49 is ML-DSA-65).
    expect(() => passkeyPublicKeyFromCose(cbor([0xa3, 0x01, 0x07, 0x03, 0x38, 0x30, 0x20], pubItem))).toThrow(ManateeError);
    // An algorithm the wallet does not use (-51), a key type it does not know, trailing bytes.
    expect(() => passkeyPublicKeyFromCose(cbor([0xa3, 0x01, 0x07, 0x03, 0x38, 0x32, 0x20], pubItem))).toThrow(ManateeError);
    expect(() => passkeyPublicKeyFromCose(cbor([0xa3, 0x01, 0x06, 0x03, 0x38, 0x31, 0x20], pubItem))).toThrow(ManateeError);
    expect(() => passkeyPublicKeyFromCose(cbor([0xa3, 0x01, 0x07, 0x03, 0x38, 0x31, 0x20], pubItem, [0x00]))).toThrow(/trailing/);
    // An EC2 algorithm on an AKP key, and an indefinite-length map.
    expect(() => passkeyPublicKeyFromCose(cbor([0xa3, 0x01, 0x07, 0x03, 0x26, 0x20], pubItem))).toThrow(ManateeError);
    expect(() => passkeyPublicKeyFromCose(cbor([0xbf, 0x01, 0x07, 0xff]))).toThrow(ManateeError);
  });

  it('refuses an EC2 key with its private scalar', () => {
    const p = new SoftAuthenticator({ secretKey: fill(32, 7), credentialId: fill(16, 1) });
    const cose = p.coseKey();
    const withD = concatBytes(new Uint8Array([0xa6]), cose.subarray(1), new Uint8Array([0x23, 0x58, 0x20]), fill(32, 1));
    expect(() => passkeyPublicKeyFromCose(withD)).toThrow(/private/);
  });
});

describe('ML-DSA passkey key_data and rules', () => {
  const a = soft();
  const passkey: PasskeyPublicKeys = { publicKey: a.key, feePublicKey, credentialId: a.credentialId };
  const keyData = buildPasskeyKeyData(passkey);
  const rule = (over: Partial<ContextRule> = {}): ContextRule => ({
    id: 3,
    contextType: { type: 'Default' },
    name: 'manatee#02',
    signers: [{ type: 'External', verifier: contracts.mlDsaPasskeyVerifier, keyData }],
    signerIds: [0],
    policies: [],
    policyIds: [],
    validUntil: null,
    ...over,
  });

  it('lays out key_data as section 5 says', () => {
    expect(keyData).toEqual(concatBytes(sha256(a.publicKey), new Uint8Array([0x01, 0x57, 0x03]), feePublicKey, a.credentialId));
    expect(parseMlDsaPasskeyKeyData(keyData)).toEqual({ algorithm: 'ML-DSA-87', publicKeyHash: sha256(a.publicKey), feePublicKey, credentialId: a.credentialId });
    expect(buildPasskeyKeyData({ ...passkey, credentialId: fill(189, 1) })).toHaveLength(256);
    expect(() => buildPasskeyKeyData({ ...passkey, credentialId: fill(190, 1) })).toThrow(ManateeError);
    expect(() => parseMlDsaPasskeyKeyData(keyData.subarray(0, 67))).toThrow(ManateeError);
    const role = keyData.slice();
    role[34] = 0x01;
    expect(() => parseMlDsaPasskeyKeyData(role)).toThrow(ManateeError);
    const param = keyData.slice();
    param[33] = 0x58;
    expect(() => parseMlDsaPasskeyKeyData(param)).toThrow(ManateeError);
  });

  it('classifies only the exact shape on the known verifier', () => {
    const c = classifyRule(rule(), verifiers);
    expect(c.kind).toBe('ml-dsa-passkey');
    expect(ruleProtection(c)).toBe('post-quantum');
    expect(classifyRule(rule(), { p256: verifiers.p256, mlDsa: verifiers.mlDsa }).kind).toBe('custom');
    expect(classifyRule(rule({ validUntil: 100 }), verifiers)).toMatchObject({ kind: 'custom', reason: 'expiry' });
    expect(classifyRule(rule({ policies: [contracts.keyRegistry], policyIds: [0] }), verifiers)).toMatchObject({ kind: 'custom', reason: 'policies' });
    expect(classifyRule(rule({ contextType: { type: 'CallContract', contract: contracts.keyRegistry } }), verifiers)).toMatchObject({ kind: 'custom' });
    // Its key_data on another verifier, or a hardening key beside it.
    expect(classifyRule(rule({ signers: [{ type: 'External', verifier: contracts.mlDsaVerifier, keyData }] }), verifiers).kind).toBe('custom');
    const hardening = { type: 'External' as const, verifier: contracts.mlDsaVerifier, keyData: concatBytes(fill(32, 1), new Uint8Array([1, 0x57, 2])) };
    expect(classifyRule(rule({ signers: [rule().signers[0]!, hardening], signerIds: [0, 1] }), verifiers).kind).toBe('custom');
    // A recovery-code layout on the passkey verifier.
    const recoveryLayout = concatBytes(sha256(a.publicKey), new Uint8Array([0x01, 0x57, 0x01]), feePublicKey, a.credentialId);
    expect(classifyRule(rule({ signers: [{ type: 'External', verifier: contracts.mlDsaPasskeyVerifier, keyData: recoveryLayout }] }), verifiers)).toMatchObject({ kind: 'custom', reason: 'key-data' });
  });

  it('finds the rule by credential id', () => {
    const p = new SoftAuthenticator({ secretKey: fill(32, 7), credentialId: fill(16, 1) });
    const p256Rule: ContextRule = rule({
      id: 0,
      signers: [{ type: 'External', verifier: contracts.p256Verifier, keyData: buildPasskeyKeyData({ publicKey: p.key, feePublicKey, credentialId: p.credentialId }) }],
    });
    const view = accountView([p256Rule, rule()], verifiers);
    expect(view.passkeys.map((r) => r.kind)).toEqual(['p256', 'ml-dsa-passkey']);
    expect(rulesForCredential(view, a.credentialId).map((r) => r.rule.id)).toEqual([3]);
    expect(view.protection).toBe('classical');
  });
});

describe('batches with an ML-DSA passkey', () => {
  const a = soft();
  const passkey: PasskeyPublicKeys = { publicKey: a.key, feePublicKey, credentialId: a.credentialId };

  it('registers the key before the rule, in a batch and in the constructor', () => {
    const ops = addPasskeyOps({ contracts, name: 'manatee#02', passkey });
    expect(ops.map((o) => o.op)).toEqual(['Call', 'AddRule']);
    expect(ops[0]).toEqual(registerPasskeyKeyOp({ contracts, publicKey: a.key }));
    expect(ops[0]).toMatchObject({ contract: contracts.keyRegistry, fn: 'register', args: [{ type: 'bytes', value: a.publicKey }] });
    const create = createWalletOps({
      contracts,
      account: encodeContractAddress(fill(32, 8)),
      passkey,
      recovery: { publicKey: fill(2592, 1), backupFeeSignerPublicKey: fill(32, 2), feeAccountPublicKey: feePublicKey },
      lookupSecretKey: fill(32, 3),
    });
    expect(create.map((o) => (o.op === 'Call' ? `Call ${o.fn}` : o.op))).toEqual(['Call register', 'AddRule', 'AddRule', 'Call register']);
    expect((create[0] as { contract: string }).contract).toBe(contracts.keyRegistry);
  });

  it('refuses without the contracts, a P-256 registration, and any hardening', () => {
    const { mlDsaPasskeyVerifier: _v, keyRegistry: _r, ...without } = contracts;
    expect(() => addPasskeyOps({ contracts: without, name: 'x', passkey })).toThrow(ManateeError);
    const p = new SoftAuthenticator({ secretKey: fill(32, 7), credentialId: fill(16, 1) });
    expect(() => registerPasskeyKeyOp({ contracts, publicKey: p.key })).toThrow(ManateeError);
    expect(() => addPasskeyOps({ contracts, name: 'x', passkey, hardeningKeyHash: fill(32, 1) })).toThrow(/hardening/);
    expect(() => protectionOnStep1Ops({ contracts, name: 'x', passkey, hardeningKeyHash: fill(32, 1) })).toThrow(/hardening/);
    expect(() => protectionOffStep1Ops({ contracts, name: 'x', passkey })).toThrow(/hardening/);
    expect(() =>
      createWalletOps({
        contracts,
        account: encodeContractAddress(fill(32, 8)),
        passkey,
        recovery: { publicKey: fill(2592, 1), backupFeeSignerPublicKey: fill(32, 2), feeAccountPublicKey: passkey.feePublicKey },
        lookupSecretKey: fill(32, 3),
        hardeningKeyHash: fill(32, 1),
      }),
    ).toThrow(/hardening/);
  });
});

describe('add requests for an ML-DSA passkey', () => {
  const pairing = makePairingCode({ networkPassphrase: 'Test SDF Network ; September 2015', contractId: fill(32, 0x11), nonce: fill(16, 0x22) });
  const a = soft();
  const fee = { publicKey: a.key, feePublicKey: ed25519KeyPairFromSeed(fill(32, 3)).publicKey, credentialId: a.credentialId };
  const challenge = addRequestChallenge(pairing, fee);
  const text = buildAddRequest(fee, a.assert(challenge));
  const check = (request: string) => verifyAddRequest({ request, pairing, origin: SOFT_ORIGIN, rpId: SOFT_RP_ID });

  it('is about 10,000 characters and passes every check', () => {
    expect(text.startsWith(PAIRING.requestPrefix)).toBe(true);
    expect(text.length).toBeGreaterThan(9_500);
    expect(text.length).toBeLessThan(10_500);
    const r = check(text);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.passkey.publicKey).toEqual(a.key);
    expect(parseAddRequest(text).signature).toHaveLength(4627);
  });

  it('binds the algorithm and the key in the challenge, and has no hardening hash', () => {
    const p256 = addRequestChallenge(pairing, { ...fee, publicKey: new SoftAuthenticator({ secretKey: fill(32, 7), credentialId: fill(1, 1) }).key, hardeningKeyHash: fill(32, 1) });
    expect(challenge).not.toEqual(p256);
    expect(addRequestChallenge(pairing, { ...fee, publicKey: { algorithm: 'ML-DSA-65', bytes: a.publicKey.subarray(0, 1952) } })).not.toEqual(challenge);
    const withHash = { ...fee, hardeningKeyHash: fill(32, 1) } as unknown as Parameters<typeof addRequestChallenge>[1];
    expect(() => addRequestChallenge(pairing, withHash)).toThrow(/no hardening key/);
    const other = new SoftMlDsaAuthenticator({ seed: fill(32, 10), credentialId: a.credentialId });
    const swapped = buildAddRequest({ ...fee, publicKey: other.key }, other.assert(challenge));
    expect(check(swapped)).toEqual({ ok: false, problems: ['challenge'] });
  });

  it('refuses a bad signature, a wrong origin, and malformed bytes', () => {
    const bytes = base64urlnopad.decode(text.slice(PAIRING.requestPrefix.length));
    const flip = (at: number) => {
      const b = bytes.slice();
      b[at]! ^= 1;
      return PAIRING.requestPrefix + base64urlnopad.encode(b);
    };
    expect(check(flip(bytes.length - 10))).toEqual({ ok: false, problems: ['signature'] });
    expect(check(flip(1))).toEqual({ ok: false, problems: ['algorithm'] });
    expect(check(flip(0))).toEqual({ ok: false, problems: ['version'] });
    expect(check(PAIRING.requestPrefix + base64urlnopad.encode(bytes.subarray(0, 3000)))).toEqual({ ok: false, problems: ['truncated'] });
    expect(check(PAIRING.requestPrefix + base64urlnopad.encode(concatBytes(bytes, new Uint8Array([0]))))).toEqual({ ok: false, problems: ['trailing-bytes'] });
    const elsewhere = new SoftMlDsaAuthenticator({ seed: fill(32, 9), credentialId: a.credentialId, origin: 'https://other.example' });
    expect(check(buildAddRequest(fee, elsewhere.assert(challenge)))).toEqual({ ok: false, problems: ['origin'] });
    // An assertion by another key does not even build.
    const other = new SoftMlDsaAuthenticator({ seed: fill(32, 10), credentialId: a.credentialId });
    expect(() => buildAddRequest(fee, other.assert(challenge))).toThrow(ManateeError);
  });
});

describe('spec/vectors/ml-dsa-passkey.json', () => {
  const v = JSON.parse(readFileSync(new URL('../../../spec/vectors/ml-dsa-passkey.json', import.meta.url), 'utf8')) as {
    keys: { passkey: { public_key_hex: string; param: 'ML-DSA-87' } };
    key_data: { valid: { param: string; public_key_sha256_hex: string; fee_public_key_hex: string; credential_id_hex: string; key_data_hex: string }[]; invalid: { key_data_hex: string }[] };
    sig_data: { authenticator_data_hex: string; client_data_json: string; signature_hex: string; sig_data_xdr_hex: string; digest_hex: string };
    add_request: { origin: string; rp_id: string; pairing_text: string; request: string; passkey: { public_key_hex: string } };
    calls: { auth_digest_hex: string; authenticator_data_hex: string; client_data_json: string; signature_hex: string }[];
  };
  const h = (x: string) => Uint8Array.from(Buffer.from(x, 'hex'));
  const key = passkeyPublicKey('ML-DSA-87', h(v.keys.passkey.public_key_hex));

  it('parses every valid key_data and refuses every invalid one', () => {
    for (const c of v.key_data.valid) {
      expect(parseMlDsaPasskeyKeyData(h(c.key_data_hex))).toEqual({
        algorithm: c.param,
        publicKeyHash: h(c.public_key_sha256_hex),
        feePublicKey: h(c.fee_public_key_hex),
        credentialId: h(c.credential_id_hex),
      });
    }
    for (const c of v.key_data.invalid) expect(() => parseMlDsaPasskeyKeyData(h(c.key_data_hex))).toThrow(ManateeError);
  });

  it('has sig_data and a call signature that verify', () => {
    const s = v.sig_data;
    const assertion = { authenticatorData: h(s.authenticator_data_hex), clientDataJSON: new TextEncoder().encode(s.client_data_json), signature: h(s.signature_hex) };
    expect(verifyPasskeyAssertion(key, assertion)).toBe(true);
    expect(Buffer.from(passkeyAssertionSigData(key, assertion)).toString('hex')).toBe(s.sig_data_xdr_hex);
    const c = v.calls[0]!;
    expect(c.client_data_json).toContain(base64urlnopad.encode(h(c.auth_digest_hex)));
    expect(verifyPasskeyAssertion(key, { authenticatorData: h(c.authenticator_data_hex), clientDataJSON: new TextEncoder().encode(c.client_data_json), signature: h(c.signature_hex) })).toBe(true);
  });

  it('has an add request that passes the checks', () => {
    const a = v.add_request;
    const r = verifyAddRequest({ request: a.request, pairing: parsePairingCode(a.pairing_text), origin: a.origin, rpId: a.rp_id });
    expect(r.ok).toBe(true);
    if (r.ok) expect(Buffer.from(r.passkey.publicKey.bytes).toString('hex')).toBe(a.passkey.public_key_hex);
  });
});

describe('registration extensions after the COSE key', () => {
  const a = soft();
  // {"hmac-secret": true}: a text key and a simple value (major type 7).
  const hmacSecret = new Uint8Array([0xa1, 0x6b, ...new TextEncoder().encode('hmac-secret'), 0xf5]);
  const withFlags = (ad: Uint8Array, set: number) => {
    const out = ad.slice();
    out[32] = (out[32] as number) | set;
    return out;
  };

  it('reads a key followed by extensions such as hmac-secret: true (ED set)', () => {
    const ad = withFlags(concatBytes(a.registrationAuthenticatorData(), hmacSecret), 0x80);
    expect(passkeyFromAuthenticatorData(ad).publicKey).toEqual(a.key);
    // A tag and a float in the extensions are read too.
    const tagged = new Uint8Array([0xa2, 0x01, 0xc1, 0x1a, 0, 0, 0, 1, 0x02, 0xfb, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(passkeyFromAuthenticatorData(withFlags(concatBytes(a.registrationAuthenticatorData(), tagged), 0x80)).publicKey).toEqual(a.key);
  });

  it('wants the ED flag exactly when extensions follow, and a map', () => {
    expect(() => passkeyFromAuthenticatorData(concatBytes(a.registrationAuthenticatorData(), hmacSecret))).toThrow(ManateeError);
    expect(() => passkeyFromAuthenticatorData(withFlags(a.registrationAuthenticatorData(), 0x80))).toThrow(/extensions/);
    for (const notMap of [[0xf5], [0x41, 0x00], [0x80]]) {
      expect(() => passkeyFromAuthenticatorData(withFlags(concatBytes(a.registrationAuthenticatorData(), new Uint8Array(notMap)), 0x80))).toThrow(/map/);
    }
  });

  it('still refuses simple values and tags inside the COSE key, and reports bad UTF-8 as its own error', () => {
    const pub = a.publicKey;
    const withTrue = new Uint8Array([0xa4, 0x01, 0x07, 0x03, 0x38, 0x31, 0x20, 0x59, pub.length >> 8, pub.length & 0xff, ...pub, 0x04, 0xf5]);
    expect(() => passkeyPublicKeyFromCose(withTrue)).toThrow(ManateeError);
    const badText = new Uint8Array([0xa4, 0x01, 0x07, 0x03, 0x38, 0x31, 0x20, 0x59, pub.length >> 8, pub.length & 0xff, ...pub, 0x62, 0xc3, 0x28, 0x01]);
    expect(() => passkeyPublicKeyFromCose(badText)).toThrow(ManateeError);
  });
});
