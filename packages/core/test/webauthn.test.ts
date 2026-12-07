import { createHash, createPublicKey, verify as nodeVerify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { p256 } from '@noble/curves/nist.js';
import {
  AUTHENTICATOR_FLAGS,
  ManateeError,
  P256_ORDER,
  assertionMessageHash,
  bytesToHex,
  checkAssertion,
  decodeScVal,
  derSignatureToCompact,
  expectStruct,
  expectType,
  normaliseCompactSignature,
  passkeySigData,
  rpIdHash,
  verifyPasskeySignature,
} from '../src/index.ts';
import { SOFT_ORIGIN, SOFT_RP_ID, SoftAuthenticator } from '../testing/soft-authenticator.ts';

const n = P256_ORDER;
const half = n >> 1n;
const big = (b: Uint8Array) => BigInt('0x' + (bytesToHex(b) || '0'));
const be = (v: bigint, len?: number) => {
  let h = v.toString(16);
  if (h.length % 2) h = '0' + h;
  const bytes = Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
  return len === undefined ? bytes : new Uint8Array([...new Uint8Array(len - bytes.length), ...bytes]);
};
/** DER INTEGER content for a positive value (minimal, with a 0x00 when the high bit is set). */
const derInt = (v: bigint) => {
  const b = be(v);
  return b[0]! & 0x80 ? new Uint8Array([0, ...b]) : b;
};
const der = (r: Uint8Array, s: Uint8Array) =>
  new Uint8Array([0x30, 4 + r.length + s.length, 0x02, r.length, ...r, 0x02, s.length, ...s]);

const auth = new SoftAuthenticator({
  secretKey: new Uint8Array(32).fill(7),
  credentialId: new Uint8Array(20).fill(0xc1),
});

describe('DER to r || s', () => {
  it('converts and keeps a low s', () => {
    const r = 0x1234n;
    const s = 0x5678n;
    const out = derSignatureToCompact(der(derInt(r), derInt(s)));
    expect(out).toHaveLength(64);
    expect(big(out.subarray(0, 32))).toBe(r); // short integers are left-padded
    expect(big(out.subarray(32))).toBe(s);
  });

  it('replaces a high s by n - s', () => {
    const r = n - 5n; // high bit set: 33-byte INTEGER with a leading zero
    const s = n - 7n;
    const out = derSignatureToCompact(der(derInt(r), derInt(s)));
    expect(big(out.subarray(0, 32))).toBe(r);
    expect(big(out.subarray(32))).toBe(7n);
    // s exactly n/2 is low; n/2 + 1 is high.
    expect(big(derSignatureToCompact(der(derInt(1n), derInt(half))).subarray(32))).toBe(half);
    expect(big(derSignatureToCompact(der(derInt(1n), derInt(half + 1n))).subarray(32))).toBe(n - half - 1n);
  });

  it('accepts real signatures with leading zeros and short integers', () => {
    // Search a few deterministic signatures for each edge case.
    let sawPadded = false;
    let sawShort = false;
    let sawHigh = false;
    for (let i = 0; i < 400 && !(sawPadded && sawShort && sawHigh); i++) {
      const msg = new Uint8Array(32).fill(i & 0xff);
      msg[0] = i >> 8;
      const sig = p256.sign(msg, auth.secretKey, { prehash: false, lowS: false, format: 'der' });
      const rLen = sig[3]!;
      const sLen = sig[5 + rLen]!;
      sawPadded ||= rLen === 33 || sLen === 33;
      sawShort ||= rLen < 32 || sLen < 32;
      const compact = derSignatureToCompact(sig);
      sawHigh ||= big(p256.Signature.fromBytes(sig, 'der').toBytes('compact').subarray(32)) > half;
      expect(big(compact.subarray(32)) <= half).toBe(true);
      expect(p256.verify(compact, msg, auth.publicKey, { prehash: false, lowS: true })).toBe(true);
    }
    expect([sawPadded, sawShort, sawHigh]).toEqual([true, true, true]);
  });

  it('rejects malformed DER', () => {
    const ok = der(derInt(5n), derInt(6n));
    const bad = (bytes: Uint8Array) => expect(() => derSignatureToCompact(bytes)).toThrow(ManateeError);
    bad(ok.subarray(0, ok.length - 1)); // truncated
    bad(new Uint8Array([...ok, 0])); // trailing byte
    bad(new Uint8Array([0x31, ...ok.subarray(1)])); // not a SEQUENCE
    bad(new Uint8Array([0x30, ok[1]! + 1, ...ok.subarray(2)])); // wrong SEQUENCE length
    bad(new Uint8Array([0x30, 0x81, ok[1]!, ...ok.subarray(2)])); // long-form length
    bad(der(new Uint8Array([0, 5]), derInt(6n))); // non-minimal leading zero
    bad(der(new Uint8Array([0x80]), derInt(6n))); // negative
    bad(der(new Uint8Array([0]), derInt(6n))); // zero
    bad(der(derInt(n), derInt(6n))); // r = n
    bad(der(derInt(5n), derInt(n + 1n))); // s > n
    bad(der(new Uint8Array(34).fill(1), derInt(6n))); // too long
    bad(new Uint8Array([0x30, 0x06, 0x03, 0x01, 0x05, 0x02, 0x01, 0x06])); // not an INTEGER
    bad(new Uint8Array(0));
  });

  it('normalises compact signatures too', () => {
    const r = be(9n, 32);
    const high = normaliseCompactSignature(new Uint8Array([...r, ...be(n - 3n, 32)]));
    expect(big(high.subarray(32))).toBe(3n);
    expect(() => normaliseCompactSignature(new Uint8Array(64))).toThrow(ManateeError);
    expect(() => normaliseCompactSignature(new Uint8Array(63))).toThrow(ManateeError);
  });
});

describe('passkey sig_data', () => {
  it('is the XDR of {authenticator_data, client_data, signature}', () => {
    const challenge = new Uint8Array(32).fill(0xab);
    const a = auth.assert(challenge);
    const sigData = passkeySigData(a);
    const s = expectStruct(
      decodeScVal(sigData),
      ['authenticator_data', 'client_data', 'signature'] as const,
      'sig',
    );
    expect(expectType(s.authenticator_data, 'bytes', '').value).toEqual(a.authenticatorData);
    expect(expectType(s.client_data, 'bytes', '').value).toEqual(a.clientDataJSON);
    const sig = expectType(s.signature, 'bytes', '').value;
    expect(sig).toEqual(derSignatureToCompact(a.signature));
    expect(verifyPasskeySignature(auth.publicKey, a.authenticatorData, a.clientDataJSON, sig)).toBe(true);
  });

  it('verifies with node:crypto (OpenSSL) as well', () => {
    const a = auth.assert(new Uint8Array(32).fill(1));
    const key = createPublicKey({
      key: Buffer.concat([
        Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex'),
        auth.publicKey,
      ]),
      format: 'der',
      type: 'spki',
    });
    const message = Buffer.concat([
      a.authenticatorData,
      createHash('sha256').update(a.clientDataJSON).digest(),
    ]);
    expect(nodeVerify('sha256', message, key, Buffer.from(a.signature))).toBe(true);
    const compact = derSignatureToCompact(a.signature);
    expect(nodeVerify('sha256', message, { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(compact))).toBe(
      true,
    );
  });

  it('refuses oversized client data and short authenticator data', () => {
    const a = auth.assert(new Uint8Array(32));
    expect(() => passkeySigData({ ...a, clientDataJSON: new Uint8Array(1025) })).toThrow(ManateeError);
    expect(() => passkeySigData({ ...a, authenticatorData: a.authenticatorData.subarray(0, 36) })).toThrow(
      ManateeError,
    );
  });

  it('rejects wrong verification inputs', () => {
    const a = auth.assert(new Uint8Array(32));
    const sig = derSignatureToCompact(a.signature);
    expect(
      verifyPasskeySignature(auth.publicKey, a.authenticatorData, a.clientDataJSON.subarray(1), sig),
    ).toBe(false);
    expect(
      verifyPasskeySignature(auth.publicKey.subarray(1), a.authenticatorData, a.clientDataJSON, sig),
    ).toBe(false);
    expect(
      verifyPasskeySignature(auth.publicKey, a.authenticatorData, a.clientDataJSON, sig.subarray(1)),
    ).toBe(false);
  });
});

describe('checkAssertion', () => {
  const challenge = new Uint8Array(32).fill(0x5c);
  const base = () => {
    const a = auth.assert(challenge);
    return {
      authenticatorData: a.authenticatorData,
      clientDataJSON: a.clientDataJSON,
      challenge,
      origin: SOFT_ORIGIN,
      rpId: SOFT_RP_ID,
    };
  };
  const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
  const problems = (p: Parameters<typeof checkAssertion>[0]) => checkAssertion(p).problems;

  it('accepts a good assertion and matches the message hash', () => {
    expect(checkAssertion(base())).toEqual({ ok: true, problems: [] });
    const b = base();
    expect(assertionMessageHash(b.authenticatorData, b.clientDataJSON)).toHaveLength(32);
  });

  it('reports each problem', () => {
    const b = base();
    const client = JSON.parse(new TextDecoder().decode(b.clientDataJSON)) as Record<string, unknown>;
    expect(problems({ ...b, clientDataJSON: json({ ...client, type: 'webauthn.create' }) })).toEqual([
      'type',
    ]);
    expect(problems({ ...b, type: 'webauthn.create' })).toEqual(['type']);
    expect(problems({ ...b, challenge: new Uint8Array(32) })).toEqual(['challenge']);
    expect(problems({ ...b, origin: 'https://evil.example' })).toEqual(['origin']);
    expect(problems({ ...b, clientDataJSON: json({ ...client, crossOrigin: true }) })).toEqual([
      'cross-origin',
    ]);
    expect(
      problems({
        ...b,
        clientDataJSON: json({
          type: client['type'],
          challenge: client['challenge'],
          origin: client['origin'],
        }),
      }),
    ).toEqual([]);
    expect(problems({ ...b, rpId: 'testnet.manateewallet.com' })).toEqual(['rp-id-hash']);
    expect(problems({ ...b, clientDataJSON: new TextEncoder().encode('{"type":') })).toEqual([
      'client-data-json',
    ]);
    expect(problems({ ...b, clientDataJSON: new TextEncoder().encode('[]') })).toEqual(['client-data-json']);
    expect(problems({ ...b, clientDataJSON: new Uint8Array(1025).fill(0x20) })).toEqual([
      'client-data-too-long',
      'client-data-json',
    ]);
    expect(problems({ ...b, authenticatorData: b.authenticatorData.subarray(0, 36) })).toEqual([
      'authenticator-data-too-short',
    ]);
    const flags = (f: number) => {
      const ad = b.authenticatorData.slice();
      ad[32] = f;
      return problems({ ...b, authenticatorData: ad });
    };
    const { UP, UV, BE, BS } = AUTHENTICATOR_FLAGS;
    expect(flags(UV | BE | BS)).toEqual(['user-present']);
    expect(flags(UP | BE | BS)).toEqual(['user-verified']);
    expect(flags(UP | UV | BS)).toEqual(['backup-state']);
    expect(flags(UP | UV)).toEqual([]);
    expect(flags(UP | UV | BE)).toEqual([]);
  });

  it('builds client data like a browser', () => {
    expect(new TextDecoder().decode(auth.clientDataJSON(new Uint8Array([0xfb, 0xff])))).toBe(
      '{"type":"webauthn.get","challenge":"-_8","origin":"https://app.manateewallet.com","crossOrigin":false}',
    );
    expect(auth.authenticatorData().subarray(0, 32)).toEqual(rpIdHash('app.manateewallet.com'));
    expect(auth.authenticatorData()[32]).toBe(0x1d);
  });
});
