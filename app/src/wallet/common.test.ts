import { addRequestChallenge, buildAddRequest, ed25519KeyPairFromSeed, makePairingCode, PAIRING, parsePairingCode } from '@manatee/core';
import { SoftAuthenticator, SoftMlDsaAuthenticator } from '@manatee/core/testing';
import { describe, expect, it } from 'vitest';
import { toBase64Url } from '../lib/base64url';
import { actionKey, pathKey, sortAddRequestCheck } from './common';
import type { SwapOrder } from './types';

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

describe('the key of a passkey action', () => {
  const order: SwapOrder = { from: 'native', to: 'C1', amountIn: 5n, minOut: 4n, path: { venue: 'aquarius', route: { tokenIn: 'C0', tokenOut: 'C1', swapsChain: { type: 'vec', value: [] }, swapsChainXdr: 'AAAA' } } };
  const key = (part: Partial<SwapOrder>) => actionKey({ kind: 'swap', order: { ...order, ...part } });
  const by = (route: Partial<SwapOrder['path']['route']>): Pick<SwapOrder, 'path'> => ({ path: { venue: 'aquarius', route: { ...order.path.route, ...route } } });

  it('is the same for the same content, in whatever order', () => {
    expect(actionKey({ kind: 'rename', passkeyId: 'a', name: 'b' })).toBe(actionKey({ name: 'b', passkeyId: 'a', kind: 'rename' }));
    expect(JSON.parse(key({}))).toMatchObject({ kind: 'swap', order: { amountIn: '5n' } });
  });

  it('has a swap’s route by its XDR, not by what that decodes to', () => {
    expect(key(by({ swapsChain: { type: 'void' } }))).toBe(key({}));
    for (const other of [{ minOut: 3n }, { amountIn: 6n }, by({ swapsChainXdr: 'BBBB' }), by({ tokenIn: 'C2' })]) expect(key(other)).not.toBe(key({}));
    expect(pathKey(by({ swapsChainXdr: 'BBBB' }).path)).not.toBe(pathKey(order.path));
  });
});
