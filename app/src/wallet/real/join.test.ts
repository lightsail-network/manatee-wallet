import { describe, expect, it } from 'vitest';
import { bytesToHex, decodeContractAddress, deriveHardeningKeyPair, hexToBytes, makePairingCode, mlDsaPublicKeyHash, parseAddRequest } from '@manatee/core';
import { RealWalletService, storedHardeningHash } from './RealWalletService';
import { createDeviceStore, memoryBackend } from './storage/DeviceStore';
import { SAMPLE_OPERATIONS } from './storage/samples';
import { SoftPasskeyProvider } from './passkeys/SoftPasskeyProvider';
import { TESTNET } from '../../config/networks';
import { WALLET_ADDRESS } from '../mock/fixtures';

const contractId = decodeContractAddress(WALLET_ADDRESS);

function joiner() {
  const passkeys = new SoftPasskeyProvider({ relyingParty: { id: TESTNET.rpId, name: 'Manatee Wallet', origin: TESTNET.origin }, seed: new Uint8Array(32).fill(4) });
  const service = new RealWalletService({ network: TESTNET, passkeys, store: createDeviceStore(memoryBackend({}), 'testnet') });
  const pairing = { code: makePairingCode({ networkPassphrase: TESTNET.networkPassphrase, contractId }).text, walletAddress: WALLET_ADDRESS };
  return { passkeys, service, pairing };
}

describe('the add request a new device makes', () => {
  it('carries a P-256 passkey’s hardening key hash, from the same PRF output as its fee key', async () => {
    const { passkeys, service, pairing } = joiner();
    const made = await service.createJoinRequest(pairing, 'P-256');
    if (!made.ok) throw new Error(made.reason);
    const request = parseAddRequest(made.request);
    expect(request.publicKey.algorithm).toBe('P-256');
    const own = await passkeys.get({ challenge: new Uint8Array(32), credentialIds: [request.credentialId] });
    if (!own.ok || !own.value.prf) throw new Error('no PRF output');
    expect(request.hardeningKeyHash).toEqual(mlDsaPublicKeyHash(deriveHardeningKeyPair(own.value.prf, contractId).publicKey));
  });

  it('is made with prompts for the new passkey, which has no name yet', async () => {
    const { service, pairing } = joiner();
    const seen: unknown[] = [];
    service.passkeyPrompt.subscribe(() => {
      const state = service.passkeyPrompt.state();
      if (state.waiting) seen.push(state.what);
    });
    expect((await service.createJoinRequest(pairing, 'P-256')).ok).toBe(true);
    expect(seen[0]).toEqual({ kind: 'create', name: null });
    expect(seen.length).toBeGreaterThan(1);
    for (const what of seen.slice(1)) expect(what).toEqual({ kind: 'confirm', passkey: 'new', name: null });
  });

  it('is not shown when the signing confirmation’s PRF output gives other keys', async () => {
    const { passkeys, service, pairing } = joiner();
    passkeys.varyPrfPerGet(true);
    expect(await service.createJoinRequest(pairing, 'P-256')).toEqual({ ok: false, reason: 'unsupported' });
  });
});

describe('a stored add operation', () => {
  it('is added hardened with the hash it holds, or the hash of the key an older one holds', () => {
    const withHash = SAMPLE_OPERATIONS.find((op) => op.id === 'op-1');
    const older = SAMPLE_OPERATIONS.find((op) => op.id === 'op-1c');
    if (withHash?.kind !== 'add-passkey' || older?.kind !== 'add-passkey' || !older.hardeningPublicKey) throw new Error('unexpected samples');
    expect(bytesToHex(storedHardeningHash(withHash) ?? new Uint8Array())).toBe(withHash.hardeningKeyHash);
    expect(storedHardeningHash(older)).toEqual(mlDsaPublicKeyHash(hexToBytes(older.hardeningPublicKey)));
    const { hardeningKeyHash: _h, ...plain } = withHash;
    expect(storedHardeningHash(plain)).toBeUndefined();
  });
});
