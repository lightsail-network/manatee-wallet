import { describe, expect, it } from 'vitest';
import { RealWalletService } from './RealWalletService';
import { SoftPasskeyProvider } from './passkeys/SoftPasskeyProvider';
import { createDeviceStore, memoryBackend } from './storage/DeviceStore';
import { STORE_VERSION } from './storage/records';
import { TESTNET } from '../../config/networks';

describe('the chosen endpoint', () => {
  it('is in use from the first moment, before anything can ask the default one', () => {
    const backend = memoryBackend({ 'manatee-wallet:testnet:rpc': JSON.stringify({ v: STORE_VERSION, data: { mode: 'custom', url: 'https://rpc.example.org' } }) });
    const service = new RealWalletService({
      network: TESTNET,
      passkeys: new SoftPasskeyProvider({ relyingParty: { id: TESTNET.rpId, name: 'Manatee Wallet', origin: TESTNET.origin }, seed: new Uint8Array(32) }),
      store: createDeviceStore(backend, 'testnet'),
    });
    // Synchronously, right after construction: no await has happened yet.
    expect((service as unknown as { rpcChoice: unknown }).rpcChoice).toEqual({ mode: 'custom', url: 'https://rpc.example.org' });
  });
});
