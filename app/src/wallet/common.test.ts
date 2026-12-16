import { addRequestChallenge, buildAddRequest, ed25519KeyPairFromSeed, makePairingCode, PAIRING, parsePairingCode } from '@manatee/core';
import { SoftAuthenticator, SoftMlDsaAuthenticator } from '@manatee/core/testing';
import { describe, expect, it } from 'vitest';
import { toBase64Url } from '../lib/base64url';
import { sortAddRequestCheck } from './common';

const SITE = { origin: 'https://app.manateewallet.com', rpId: 'app.manateewallet.com' };

describe('sortAddRequestCheck', () => {
  it('calls a request with an unknown algorithm not a request', () => {
    const pairing = makePairingCode({ networkPassphrase: 'Test SDF Network ; September 2015', contractId: new Uint8Array(32).fill(7) }).text;
    const bytes = new Uint8Array(200);
    bytes[0] = PAIRING.requestVersion;
    bytes[1] = 0xff;
    expect(sortAddRequestCheck(pairing, PAIRING.requestPrefix + toBase64Url(bytes), SITE)).toEqual({ ok: false, reason: 'not-a-request' });
  });

  it('refuses an ML-DSA passkey’s request outright where the network has no ML-DSA passkey contracts, by its algorithm', () => {
    const code = makePairingCode({ networkPassphrase: 'Test SDF Network ; September 2015', contractId: new Uint8Array(32).fill(7) });
    const fee = ed25519KeyPairFromSeed(new Uint8Array(32).fill(5)).publicKey;
    const device = new SoftMlDsaAuthenticator({ seed: new Uint8Array(32).fill(3), credentialId: new Uint8Array(16).fill(4), rpId: SITE.rpId, origin: SITE.origin });
    const passkey = { publicKey: device.key, credentialId: device.credentialId, feePublicKey: fee };
    const request = buildAddRequest(passkey, device.assert(addRequestChallenge(parsePairingCode(code.text), passkey)));
    expect(request.startsWith(PAIRING.requestPrefix)).toBe(true);
    expect(sortAddRequestCheck(code.text, request, { ...SITE, mlDsaPasskeys: true })).toMatchObject({ ok: true });
    expect(sortAddRequestCheck(code.text, request, { ...SITE, mlDsaPasskeys: false })).toEqual({ ok: false, reason: 'not-a-request' });
    // A P-256 passkey's request, under the same prefix, is still one.
    const p256 = new SoftAuthenticator({ secretKey: new Uint8Array(32).fill(6), credentialId: new Uint8Array(16).fill(4), rpId: SITE.rpId, origin: SITE.origin });
    const hardened = { publicKey: p256.key, hardeningKeyHash: new Uint8Array(32).fill(9), credentialId: p256.credentialId, feePublicKey: fee };
    const p256Request = buildAddRequest(hardened, p256.assert(addRequestChallenge(parsePairingCode(code.text), hardened)));
    expect(sortAddRequestCheck(code.text, p256Request, { ...SITE, mlDsaPasskeys: false })).toMatchObject({ ok: true });
  });
});
