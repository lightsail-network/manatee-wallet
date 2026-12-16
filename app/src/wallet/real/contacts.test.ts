import { describe, expect, it } from 'vitest';
import { RealWalletService } from './RealWalletService';
import { SoftPasskeyProvider } from './passkeys/SoftPasskeyProvider';
import { createDeviceStore, memoryBackend } from './storage/DeviceStore';
import { TESTNET } from '../../config/networks';
import { contactsJson, type Contact } from '../../lib/contacts';

const KEY = 'manatee-wallet:testnet:contacts';
const ALICE: Contact = { name: 'Alice', address: 'GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM', relay: false, memo: '' };

function service(backend = memoryBackend()) {
  return new RealWalletService({
    network: TESTNET,
    passkeys: new SoftPasskeyProvider({ relyingParty: { id: TESTNET.rpId, name: 'Manatee Wallet', origin: TESTNET.origin }, seed: new Uint8Array(32) }),
    store: createDeviceStore(backend, 'testnet'),
  });
}

describe("the wallet's contacts", () => {
  it('are saved and read with no session, as the contacts document of this network', async () => {
    const backend = memoryBackend();
    await service(backend).saveContacts([ALICE]);
    expect(backend.get(KEY)).toBe(contactsJson([ALICE], TESTNET.networkPassphrase));
    // Another service on the same browser storage: a reload, or another wallet signed in.
    expect(await service(backend).getContacts()).toEqual([ALICE]);
  });

  it('show none for a list this version cannot read, and refuse to save over it', async () => {
    const newer = contactsJson([ALICE], TESTNET.networkPassphrase).replace('"version":1', '"version":2');
    const backend = memoryBackend({ [KEY]: newer });
    const wallet = service(backend);
    expect(await wallet.getContacts()).toEqual([]);
    await expect(wallet.saveContacts([ALICE])).rejects.toThrow();
    expect(backend.get(KEY)).toBe(newer);
  });
});
