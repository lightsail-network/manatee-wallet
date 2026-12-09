import { describe, expect, it } from 'vitest';
import { COSE_ALGORITHM, PASSKEY_ALGORITHMS_OFFERED } from '@manatee/core';
import { RealWalletService } from './RealWalletService';
import { createDeviceStore, memoryBackend } from './storage/DeviceStore';
import { TESTNET, type NetworkConfig } from '../../config/networks';
import { newPasskeys } from '../createReal';
import { SoftPasskeyProvider } from './passkeys/SoftPasskeyProvider';

/** A password manager that refuses every creation, keeping the algorithm list of each request. */
function refusing(name: 'NotSupportedError' | 'NotAllowedError') {
  const requests: number[][] = [];
  const credentials = {
    create(init?: CredentialCreationOptions) {
      requests.push((init?.publicKey?.pubKeyCredParams ?? []).map((p) => p.alg));
      return Promise.reject(new DOMException('refused', name));
    },
    get() {
      return Promise.reject(new DOMException('refused', 'NotAllowedError'));
    },
  };
  return { requests, credentials };
}

function walletOn(network: NetworkConfig, credentials: Pick<CredentialsContainer, 'create' | 'get'>) {
  return new RealWalletService({ network, passkeys: newPasskeys(network, credentials), store: createDeviceStore(memoryBackend({}), network.id) });
}

describe('the algorithms a new wallet asks for', () => {
  it('asks for the ML-DSA-87, 65, 44 and P-256 list first, and P-256 alone as the fallback, each from the tap', async () => {
    const browser = refusing('NotSupportedError');
    const service = walletOn(TESTNET, browser.credentials);
    expect(service.mlDsaPasskeysAvailable()).toBe(true);

    const first = service.createPasskey('ML-DSA-87');
    // Nothing awaited before the ceremony: it started within the call.
    expect(browser.requests).toEqual([[...PASSKEY_ALGORITHMS_OFFERED.withMlDsa]]);
    expect(await first).toEqual({ ok: false, reason: 'unsupported' });
    // A browser that refuses the algorithm ids themselves (NotSupportedError) is asked once more
    // with P-256 alone, inside the provider; nothing else goes out by itself.
    expect(browser.requests).toEqual([[...PASSKEY_ALGORITHMS_OFFERED.withMlDsa], [COSE_ALGORITHM['P-256']]]);

    const fallback = service.createPasskey('P-256');
    expect(browser.requests[2]).toEqual([COSE_ALGORITHM['P-256']]);
    await fallback;
    expect(browser.requests).toHaveLength(3);
  });

  it('reads a dismissed ML-DSA-87-first request as cancelled', async () => {
    const browser = refusing('NotAllowedError');
    expect(await walletOn(TESTNET, browser.credentials).createPasskey('ML-DSA-87')).toEqual({ ok: false, reason: 'cancelled' });
    expect(browser.requests).toEqual([[...PASSKEY_ALGORITHMS_OFFERED.withMlDsa]]);
  });

  it('asks for nothing ML-DSA on a network without the ML-DSA passkey contracts', async () => {
    const browser = refusing('NotAllowedError');
    const service = walletOn({ ...TESTNET, contracts: { ...TESTNET.contracts, mlDsaPasskeyVerifier: null, keyRegistry: null } }, browser.credentials);
    expect(service.mlDsaPasskeysAvailable()).toBe(false);
    expect(await service.createPasskey('ML-DSA-87')).toEqual({ ok: false, reason: 'unsupported' });
    expect(browser.requests).toEqual([]);
    await service.createPasskey('P-256');
    expect(browser.requests).toEqual([[COSE_ALGORITHM['P-256']]]);
  });

  it('takes whichever key the password manager picks from the list', async () => {
    for (const makes of ['P-256', 'ML-DSA-87', 'ML-DSA-44'] as const) {
      const passkeys = new SoftPasskeyProvider({ relyingParty: { id: TESTNET.rpId, name: 'Manatee Wallet', origin: TESTNET.origin }, seed: new Uint8Array(32), algorithm: makes });
      const service = new RealWalletService({ network: TESTNET, passkeys, store: createDeviceStore(memoryBackend({}), 'testnet') });
      expect(await service.createPasskey('ML-DSA-87')).toEqual({ ok: true });
      expect(passkeys.offered).toEqual([[...PASSKEY_ALGORITHMS_OFFERED.withMlDsa]]);
      const draft = (service as unknown as { draft: { publicKey: { algorithm: string } } | null }).draft;
      expect(draft?.publicKey.algorithm).toBe(makes);
    }
  });
});
