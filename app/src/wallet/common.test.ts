import { addRequestChallenge, buildAddRequest, ed25519KeyPairFromSeed, makePairingCode, PAIRING, parsePairingCode } from '@manatee/core';
import { SoftMlDsaAuthenticator } from '@manatee/core/testing';
import { describe, expect, it } from 'vitest';
import { toBase64Url } from '../lib/base64url';
import { sortAddRequestCheck } from './common';

const SITE = { origin: 'https://app.manateewallet.com', rpId: 'app.manateewallet.com' };

describe('sortAddRequestCheck', () => {
  it('calls a version 2 request with an unknown ML-DSA parameter set not a request', () => {
    const pairing = makePairingCode({ networkPassphrase: 'Test SDF Network ; September 2015', contractId: new Uint8Array(32).fill(7) }).text;
    const bytes = new Uint8Array(200);
    bytes[0] = PAIRING.requestVersionMlDsa;
    bytes[1] = 0xff;
    expect(sortAddRequestCheck(pairing, PAIRING.requestPrefixMlDsa + toBase64Url(bytes), SITE)).toEqual({ ok: false, reason: 'not-a-request' });
  });

  it('refuses a version 2 request outright where the network has no ML-DSA passkey contracts', () => {
    const code = makePairingCode({ networkPassphrase: 'Test SDF Network ; September 2015', contractId: new Uint8Array(32).fill(7) });
    const device = new SoftMlDsaAuthenticator({ seed: new Uint8Array(32).fill(3), credentialId: new Uint8Array(16).fill(4), rpId: SITE.rpId, origin: SITE.origin });
    const passkey = { publicKey: device.key, credentialId: device.credentialId, feePublicKey: ed25519KeyPairFromSeed(new Uint8Array(32).fill(5)).publicKey };
    const request = buildAddRequest(passkey, device.assert(addRequestChallenge(parsePairingCode(code.text), passkey)));
    expect(request.startsWith(PAIRING.requestPrefixMlDsa)).toBe(true);
    expect(sortAddRequestCheck(code.text, request, { ...SITE, mlDsaPasskeys: true })).toMatchObject({ ok: true });
    expect(sortAddRequestCheck(code.text, request, { ...SITE, mlDsaPasskeys: false })).toEqual({ ok: false, reason: 'not-a-request' });
  });
});
