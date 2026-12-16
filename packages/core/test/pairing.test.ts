import { createHash, createPublicKey, verify as nodeVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ManateeError,
  NETWORK_PASSPHRASE,
  addRequestChallenge,
  buildAddRequest,
  bytesToHex,
  deriveHardeningKeyPair,
  ed25519KeyPairFromSeed,
  hexToBytes,
  makePairingCode,
  networkId,
  pairingIsForNetwork,
  parseAddRequest,
  parsePairingCode,
  verifyAddRequest,
} from '../src/index.ts';
import { SOFT_ORIGIN, SOFT_RP_ID, SoftAuthenticator } from '../testing/soft-authenticator.ts';

interface PairingFile {
  network_passphrase: string;
  origin: string;
  rp_id: string;
  pairing: {
    contract_id_hex: string;
    nonce_hex: string;
    network_id_hex: string;
    bytes_hex: string;
    text: string;
  };
  new_passkey: {
    public_key_hex: string;
    prf_hex: string;
    hardening_public_key_sha256_hex: string;
    fee_public_key_hex: string;
    credential_id_hex: string;
  };
  valid: {
    challenge_hex: string;
    authenticator_data_hex: string;
    client_data_json: string;
    signature_hex: string;
    request_hex: string;
    request: string;
  };
  invalid: { comment: string; request: string; problems: string[] }[];
}

const v = JSON.parse(
  readFileSync(new URL('../../../spec/vectors/pairing.json', import.meta.url), 'utf8'),
) as PairingFile;
const sha256 = (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());

describe('pairing.json', () => {
  const pairing = parsePairingCode(v.pairing.text);

  it('parses the pairing code', () => {
    expect(bytesToHex(pairing.bytes)).toBe(v.pairing.bytes_hex);
    expect(bytesToHex(pairing.networkId)).toBe(v.pairing.network_id_hex);
    expect(bytesToHex(pairing.contractId)).toBe(v.pairing.contract_id_hex);
    expect(bytesToHex(pairing.nonce)).toBe(v.pairing.nonce_hex);
    expect(pairingIsForNetwork(pairing, v.network_passphrase)).toBe(true);
    expect(pairingIsForNetwork(pairing, NETWORK_PASSPHRASE.mainnet)).toBe(false);
  });

  it('accepts the valid request and returns its fields', () => {
    const r = verifyAddRequest({ request: v.valid.request, pairing, origin: v.origin, rpId: v.rp_id });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.passkey.publicKey.algorithm).toBe('P-256');
    expect(bytesToHex(r.passkey.publicKey.bytes)).toBe(v.new_passkey.public_key_hex);
    expect(bytesToHex(r.passkey.hardeningKeyHash ?? new Uint8Array())).toBe(v.new_passkey.hardening_public_key_sha256_hex);
    expect(bytesToHex(r.passkey.feePublicKey)).toBe(v.new_passkey.fee_public_key_hex);
    expect(bytesToHex(r.passkey.credentialId)).toBe(v.new_passkey.credential_id_hex);
  });

  it('takes the hardening hash from the PRF output, as section 3 derives the key', () => {
    const p = v.new_passkey;
    const hardening = deriveHardeningKeyPair(hexToBytes(p.prf_hex), hexToBytes(v.pairing.contract_id_hex));
    expect(bytesToHex(sha256(hardening.publicKey))).toBe(p.hardening_public_key_sha256_hex);
  });

  it('computes the challenge as the section says', () => {
    const p = v.new_passkey;
    const expected = sha256(
      new Uint8Array([
        ...new TextEncoder().encode('manatee-wallet/add-request/v1'),
        ...hexToBytes(v.pairing.bytes_hex),
        0x01,
        ...hexToBytes(p.public_key_hex),
        ...hexToBytes(p.hardening_public_key_sha256_hex),
        ...hexToBytes(p.fee_public_key_hex),
        ...hexToBytes(p.credential_id_hex),
      ]),
    );
    expect(bytesToHex(expected)).toBe(v.valid.challenge_hex);
    const parsed = parseAddRequest(v.valid.request);
    expect(addRequestChallenge(pairing, parsed)).toEqual(expected);
    expect(JSON.parse(v.valid.client_data_json).challenge).toBe(Buffer.from(expected).toString('base64url'));
  });

  it('lays the request out as the section says, and the signature verifies with OpenSSL', () => {
    const p = v.new_passkey;
    const ad = hexToBytes(v.valid.authenticator_data_hex);
    const cd = new TextEncoder().encode(v.valid.client_data_json);
    const id = hexToBytes(p.credential_id_hex);
    const layout = new Uint8Array([
      1,
      1,
      ...hexToBytes(p.public_key_hex),
      ...hexToBytes(p.hardening_public_key_sha256_hex),
      ...hexToBytes(p.fee_public_key_hex),
      id.length,
      ...id,
      ad.length >> 8,
      ad.length & 255,
      ...ad,
      cd.length >> 8,
      cd.length & 255,
      ...cd,
      ...hexToBytes(v.valid.signature_hex),
    ]);
    expect(bytesToHex(layout)).toBe(v.valid.request_hex);
    expect(v.valid.request).toBe('MANATEE-ADD-1.' + Buffer.from(layout).toString('base64url'));
    const key = createPublicKey({
      key: Buffer.concat([
        Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex'),
        hexToBytes(p.public_key_hex),
      ]),
      format: 'der',
      type: 'spki',
    });
    expect(
      nodeVerify(
        'sha256',
        Buffer.concat([ad, sha256(cd)]),
        { key, dsaEncoding: 'ieee-p1363' },
        hexToBytes(v.valid.signature_hex),
      ),
    ).toBe(true);
  });

  it.each(v.invalid.map((c) => [c.comment, c] as const))('refuses: %s', (_name, c) => {
    const r = verifyAddRequest({ request: c.request, pairing, origin: v.origin, rpId: v.rp_id });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problems).toEqual(c.problems);
    expect(c.problems).toHaveLength(1);
  });
});

describe('pairing codes', () => {
  const contractId = new Uint8Array(32).fill(5);

  it('round-trip, with a fresh nonce by default', () => {
    const a = makePairingCode({ networkPassphrase: NETWORK_PASSPHRASE.testnet, contractId });
    const b = makePairingCode({ networkPassphrase: NETWORK_PASSPHRASE.testnet, contractId });
    expect(a.nonce).not.toEqual(b.nonce);
    expect(a.text.startsWith('MANATEE-PAIR-1.')).toBe(true);
    expect(parsePairingCode(a.text)).toEqual(a);
    expect(a.networkId).toEqual(networkId(NETWORK_PASSPHRASE.testnet));
  });

  it('reject malformed texts', () => {
    const a = makePairingCode({ networkPassphrase: NETWORK_PASSPHRASE.testnet, contractId });
    const body = a.text.slice('MANATEE-PAIR-1.'.length);
    for (const bad of [
      'MANATEE-PAIR-2.' + body,
      a.text + '=',
      a.text.slice(0, -2),
      a.text + 'AA',
      'MANATEE-PAIR-1.' + Buffer.from(a.bytes).toString('base64'), // standard alphabet
      '',
    ]) {
      expect(() => parsePairingCode(bad), bad).toThrow(ManateeError);
    }
    expect(() => makePairingCode({ networkPassphrase: 'x', contractId, nonce: new Uint8Array(15) })).toThrow(
      ManateeError,
    );
    expect(() => makePairingCode({ networkPassphrase: 'x', contractId: new Uint8Array(31) })).toThrow(
      ManateeError,
    );
  });
});

describe('add requests', () => {
  const pairing = makePairingCode({
    networkPassphrase: NETWORK_PASSPHRASE.testnet,
    contractId: new Uint8Array(32).fill(5),
  });
  const a = new SoftAuthenticator({
    secretKey: new Uint8Array(32).fill(3),
    credentialId: new Uint8Array(159).fill(1),
  });
  const passkey = {
    publicKey: a.key,
    hardeningKeyHash: new Uint8Array(32).fill(8),
    feePublicKey: ed25519KeyPairFromSeed(new Uint8Array(32).fill(6)).publicKey,
    credentialId: a.credentialId,
  };

  it('accept the longest credential id and report several problems at once', () => {
    const ok = buildAddRequest(passkey, a.assert(addRequestChallenge(pairing, passkey)));
    expect(verifyAddRequest({ request: ok, pairing, origin: SOFT_ORIGIN, rpId: SOFT_RP_ID }).ok).toBe(true);
    const r = verifyAddRequest({
      request: ok,
      pairing,
      origin: 'https://other.example',
      rpId: 'other.example',
    });
    expect(r.ok ? [] : r.problems).toEqual(['origin', 'rp-id-hash']);
  });

  it('never throw for a bad request', () => {
    for (const request of ['', 'MANATEE-ADD-1.', 'MANATEE-ADD-1.AQ', 'MANATEE-ADD-1.!!', 'nonsense']) {
      const r = verifyAddRequest({ request, pairing, origin: SOFT_ORIGIN, rpId: SOFT_RP_ID });
      expect(r.ok).toBe(false);
    }
  });

  it('refuse to build from bad fields', () => {
    const assertion = a.assert(new Uint8Array(32));
    expect(() => buildAddRequest({ ...passkey, credentialId: new Uint8Array(160) }, assertion)).toThrow(
      ManateeError,
    );
    expect(() => buildAddRequest({ ...passkey, credentialId: new Uint8Array(0) }, assertion)).toThrow(
      ManateeError,
    );
    expect(() => buildAddRequest({ ...passkey, feePublicKey: new Uint8Array(31) }, assertion)).toThrow(
      ManateeError,
    );
    expect(() => buildAddRequest({ ...passkey, publicKey: { algorithm: 'P-256', bytes: a.publicKey.subarray(1) } }, assertion)).toThrow(
      ManateeError,
    );
    expect(() => parseAddRequest('MANATEE-ADD-1.AQ')).toThrow(ManateeError);
  });

  it('refuse a P-256 passkey without its hardening hash', () => {
    const assertion = a.assert(new Uint8Array(32));
    const { hardeningKeyHash: _h, ...plain } = passkey;
    const without = plain as unknown as Parameters<typeof buildAddRequest>[0];
    expect(() => addRequestChallenge(pairing, without)).toThrow(/hardening key/);
    expect(() => buildAddRequest(without, assertion)).toThrow(/hardening key/);
    expect(() => buildAddRequest({ ...passkey, hardeningKeyHash: new Uint8Array(31) }, assertion)).toThrow(ManateeError);
  });

  it('carry the hardening hash through parsing', () => {
    const text = buildAddRequest(passkey, a.assert(addRequestChallenge(pairing, passkey)));
    expect(parseAddRequest(text).hardeningKeyHash).toEqual(passkey.hardeningKeyHash);
    const r = verifyAddRequest({ request: text, pairing, origin: SOFT_ORIGIN, rpId: SOFT_RP_ID });
    expect(r.ok && r.passkey).toEqual({
      publicKey: passkey.publicKey,
      hardeningKeyHash: passkey.hardeningKeyHash,
      feePublicKey: passkey.feePublicKey,
      credentialId: passkey.credentialId,
    });
  });
});

describe('fee key check', () => {
  it('accepts real Ed25519 keys and refuses other bytes', async () => {
    const { isEd25519PublicKey, ed25519KeyPairFromSeed } = await import('../src/index.ts');
    expect(isEd25519PublicKey(ed25519KeyPairFromSeed(new Uint8Array(32).fill(4)).publicKey)).toBe(true);
    const bad = new Uint8Array(32);
    bad[0] = 2;
    expect(isEd25519PublicKey(bad)).toBe(false);
    expect(isEd25519PublicKey(new Uint8Array(31))).toBe(false);
    const nonCanonical = new Uint8Array(32).fill(0xff);
    nonCanonical[31] = 0x7f;
    expect(isEd25519PublicKey(nonCanonical)).toBe(false);
  });
});
