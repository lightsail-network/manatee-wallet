import { describe, expect, it, vi } from 'vitest';
import { createDeviceStore, localStorageBackend, memoryBackend } from './DeviceStore';
import { contactsJson, type Contact } from '../../../lib/contacts';
import { MAINNET, TESTNET } from '../../../config/networks';
import { STORE_VERSION, type RecordName, type StoredRecords } from './records';
import type { SubmissionTicket } from '../../types';
import { SAMPLE_OLDER_CREATION, SAMPLE_RECORDS, SAMPLE_SUBMISSIONS } from './samples';
import { PUBLIC_NAMES, SECRET_WORDS, type SecretFieldNames } from './secretFree';

const NAMES = Object.keys(SAMPLE_RECORDS) as RecordName[];

describe('the device store', () => {
  it('reads back every record it wrote', async () => {
    const store = createDeviceStore(memoryBackend(), 'testnet');
    for (const name of NAMES) await store.write(name, SAMPLE_RECORDS[name]);
    for (const name of NAMES) expect(await store.read(name)).toEqual(SAMPLE_RECORDS[name]);
  });

  it('keeps networks apart and versions every record', async () => {
    const backend = memoryBackend();
    const mainnet = createDeviceStore(backend, 'mainnet');
    const testnet = createDeviceStore(backend, 'testnet');
    await mainnet.write('rpc', { mode: 'default' });
    expect(await testnet.read('rpc')).toBeNull();
    expect(backend.dump()).toEqual({ 'manatee-wallet:mainnet:rpc': JSON.stringify({ v: STORE_VERSION, data: { mode: 'default' } }) });
    await testnet.write('rpc', { mode: 'custom', url: 'https://x.example' });
    await mainnet.clear();
    expect(await mainnet.read('rpc')).toBeNull();
    expect(await testnet.read('rpc')).toEqual({ mode: 'custom', url: 'https://x.example' });
  });

  it('reads missing, damaged, wrongly shaped and other-version data as nothing', async () => {
    const key = (name: string) => `manatee-wallet:local:${name}`;
    const backend = memoryBackend({
      [key('rpc')]: '{not json',
      [key('lastAccount')]: JSON.stringify({ v: STORE_VERSION, data: { walletAddress: 'C', credentialId: '!!', usedAt: 1 } }),
      [key('creation')]: JSON.stringify({ v: STORE_VERSION + 1, data: SAMPLE_RECORDS.creation }),
      [key('submissions')]: JSON.stringify({ data: [] }),
      [key('operations')]: JSON.stringify({ v: STORE_VERSION, data: [{ kind: 'protection', id: 'x', credentialId: 'AA', passkeyName: 'n', change: 'sideways', startedAt: 1 }] }),
    });
    const store = createDeviceStore(backend, 'local');
    for (const name of NAMES) expect(await store.read(name)).toBeNull();
    // A newer app's record is left as it was.
    expect(backend.get(key('creation'))).not.toBeNull();
  });

  it('refuses to write a malformed record', async () => {
    const store = createDeviceStore(memoryBackend(), 'local');
    const bad = { ...SAMPLE_RECORDS.lastAccount, credentialId: 'not base64url!' };
    await expect(store.write('lastAccount', bad)).rejects.toThrow();
  });

  it('works over localStorage, and survives storage that throws', async () => {
    localStorage.clear();
    const store = createDeviceStore(localStorageBackend(localStorage), 'mainnet');
    await store.write('lastAccount', SAMPLE_RECORDS.lastAccount);
    expect(await store.read('lastAccount')).toEqual(SAMPLE_RECORDS.lastAccount);
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
      key: () => null,
      length: 0,
      clear: () => undefined,
    } satisfies Storage;
    const broken = createDeviceStore(localStorageBackend(blocked), 'mainnet');
    expect(await broken.read('lastAccount')).toBeNull();
    await expect(broken.write('lastAccount', SAMPLE_RECORDS.lastAccount)).rejects.toThrow();
    await expect(broken.remove('lastAccount')).resolves.toBeUndefined();
  });
});

function fieldNames(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => fieldNames(v, out));
  else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      fieldNames(v, out);
    }
  }
  return out;
}

describe('nothing secret is kept on the device', () => {
  it('no field of any record looks like a secret', () => {
    const names = fieldNames(SAMPLE_RECORDS);
    expect(names.length).toBeGreaterThan(40);
    const secret = names.filter((n) => !(PUBLIC_NAMES as readonly string[]).includes(n) && SECRET_WORDS.some((w) => n.toLowerCase().includes(w)));
    expect(secret).toEqual([]);
  });

  it('the type check catches a secret-looking field, at any depth', () => {
    // These lines compile only because the guard finds the field; see records.ts for the real assertion.
    const deep: SecretFieldNames<{ a: { b: { prfOutput: string }[] } }> = 'prfOutput';
    const key: SecretFieldNames<{ feeKey: string; recoveryWords: string[] }> = 'recoveryWords';
    const none: SecretFieldNames<StoredRecords> extends never ? true : false = true;
    expect([deep, key, none]).toEqual(['prfOutput', 'recoveryWords', true]);
  });
});

describe('blocked storage', () => {
  it('reads nothing and refuses writes, instead of failing where the app starts', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    });
    try {
      const store = createDeviceStore(localStorageBackend(), 'testnet');
      expect(await store.read('lastAccount')).toBeNull();
      await expect(store.write('rpc', { mode: 'default' })).rejects.toThrow();
    } finally {
      if (original) Object.defineProperty(window, 'localStorage', original);
    }
  });
});

describe('swap tickets', () => {
  it('are kept with both assets, XLM without an id, and refused when a part is missing or malformed', async () => {
    const store = createDeviceStore(memoryBackend(), 'testnet');
    const submission = SAMPLE_SUBMISSIONS.find((s) => s.ticket.kind === 'swap')!;
    const ticket = submission.ticket as Extract<SubmissionTicket, { kind: 'swap' }>;
    await store.write('submissions', [submission]);
    expect(await store.read('submissions')).toEqual([submission]);
    const { amountIn: _, ...withoutAmount } = ticket;
    const { venue: __, ...withoutVenue } = ticket;
    for (const bad of [
      withoutAmount,
      withoutVenue,
      { ...ticket, venue: 'elsewhere' },
      { ...ticket, venue: 'toString' },
      { ...ticket, amountIn: '1.5' },
      { ...ticket, amountIn: 5_000_000_000 },
      { ...ticket, hash: 'ab' },
      { ...ticket, authExpiresAtLedger: '1036' },
      { ...ticket, from: 'XLM' },
      { ...ticket, to: { id: 'CCW6' } },
      { ...ticket, to: { id: 7, code: 'USDC' } },
    ]) {
      await expect(store.write('submissions', [{ ...submission, ticket: bad as never }]), JSON.stringify(bad)).rejects.toThrow();
    }
  });
});

describe('submissions only a newer app knows', () => {
  const KEY = 'manatee-wallet:testnet:submissions';
  const [send] = SAMPLE_SUBMISSIONS;
  const swap = SAMPLE_SUBMISSIONS.find((s) => s.ticket.kind === 'swap')!;
  const stake = { ticket: { kind: 'stake', hash: 'x', parts: [1, { a: null }] }, extra: 'kept' };
  const elsewhere = { ...swap, ticket: { ...swap.ticket, venue: 'elsewhere', steps: 3 } };
  const holding = (...data: unknown[]) => memoryBackend({ [KEY]: JSON.stringify({ v: STORE_VERSION, data }) });
  const held = (backend: ReturnType<typeof memoryBackend>) => (JSON.parse(backend.get(KEY)!) as { data: unknown[] }).data;

  it('are ignored when read, and still there, unchanged, after the others are written or removed', async () => {
    const backend = holding(stake, send, elsewhere);
    const store = createDeviceStore(backend, 'testnet');
    expect(await store.read('submissions')).toEqual([send]);
    await store.write('submissions', [send!, swap]);
    expect(held(backend)).toEqual([send, swap, stake, elsewhere]);
    expect(await store.read('submissions')).toEqual([send, swap]);
    await store.remove('submissions');
    expect(held(backend)).toEqual([stake, elsewhere]);
    expect(await store.read('submissions')).toEqual([]);
    await store.write('submissions', [swap]);
    expect(held(backend)).toEqual([swap, stake, elsewhere]);
  });

  it('do not excuse one of a known kind that is malformed', async () => {
    const { venue: _, ...withoutVenue } = swap.ticket as Extract<SubmissionTicket, { kind: 'swap' }>;
    for (const bad of [{ ...send, submittedAt: 'now' }, { ...swap, ticket: withoutVenue }, { ...swap, ticket: { ...swap.ticket, amountIn: '-1' } }, { ticket: { kind: 7 } }, { ticket: null }, 'x']) {
      expect(await createDeviceStore(holding(send, bad), 'testnet').read('submissions'), JSON.stringify(bad)).toBeNull();
      expect(await createDeviceStore(holding(stake, bad), 'testnet').read('submissions'), JSON.stringify(bad)).toBeNull();
    }
  });

  it('are looked for before a write only in the records that can have some', async () => {
    const backend = holding(send);
    const get = vi.spyOn(backend, 'get');
    const store = createDeviceStore(backend, 'testnet');
    await store.write('operations', SAMPLE_RECORDS.operations);
    await store.write('signedSwaps', SAMPLE_RECORDS.signedSwaps);
    await store.remove('creation');
    expect(get).not.toHaveBeenCalled();
    await store.write('submissions', [send!]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('leave nothing behind when there are none', async () => {
    const backend = holding(send);
    await createDeviceStore(backend, 'testnet').remove('submissions');
    expect(backend.get(KEY)).toBeNull();
  });
});

describe('passkey keys', () => {
  it('read with their algorithm, P-256 when a record has none, and only at that algorithm’s length', async () => {
    const store = createDeviceStore(memoryBackend(), 'testnet');
    const mlDsa = { ...SAMPLE_RECORDS.creation, passkey: { ...SAMPLE_RECORDS.creation.passkey, publicKey: '5a'.repeat(1312), algorithm: 'ML-DSA-44' as const } };
    await store.write('creation', mlDsa);
    expect(await store.read('creation')).toEqual(mlDsa);
    for (const passkey of [
      { ...mlDsa.passkey, algorithm: 'ML-DSA-65' as const },
      { ...mlDsa.passkey, algorithm: undefined },
      { ...SAMPLE_RECORDS.creation.passkey, algorithm: 'ML-DSA-87' as const },
      { ...mlDsa.passkey, algorithm: 'ML-DSA-99' as never },
      // A name every object has: not an algorithm.
      { ...SAMPLE_RECORDS.creation.passkey, algorithm: 'constructor' as never },
      { ...SAMPLE_RECORDS.creation.passkey, algorithm: 'toString' as never },
    ]) {
      await expect(store.write('creation', { ...mlDsa, passkey })).rejects.toThrow();
    }
  });
});

describe('creation plans', () => {
  it('read with the passkey check only (new) and with a recovery check too (older)', async () => {
    const store = createDeviceStore(memoryBackend(), 'testnet');
    await store.write('creation', SAMPLE_RECORDS.creation);
    expect(await store.read('creation')).toEqual(SAMPLE_RECORDS.creation);
    await store.write('creation', SAMPLE_OLDER_CREATION);
    expect(await store.read('creation')).toEqual(SAMPLE_OLDER_CREATION);
  });
});

describe('the contacts on this device', () => {
  const NETWORK = MAINNET.networkPassphrase;
  const KEY = 'manatee-wallet:mainnet:contacts';
  const CONTACTS: Contact[] = [
    { name: 'Alice', address: 'GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM', relay: false, memo: '' },
    { name: 'My Binance', address: 'GABFQIK63R2NETJM7T673EAMZN4RJLLGP3OFUEJU5SZVTGWUKULZJNL6', relay: true, memo: '104472291' },
  ];

  it('are the contacts document itself, under their own key for each network', () => {
    const backend = memoryBackend();
    const mainnet = createDeviceStore(backend, 'mainnet');
    expect(mainnet.readContacts(NETWORK)).toEqual([]);
    mainnet.writeContacts(CONTACTS, NETWORK);
    expect(backend.dump()).toEqual({ [KEY]: contactsJson(CONTACTS, NETWORK) });
    expect(mainnet.readContacts(NETWORK)).toEqual(CONTACTS);
    expect(createDeviceStore(backend, 'testnet').readContacts(TESTNET.networkPassphrase)).toEqual([]);
    mainnet.writeContacts([], NETWORK);
    expect(backend.dump()).toEqual({});
  });

  it('stay readable whatever STORE_VERSION is, and through clear()', async () => {
    const backend = memoryBackend();
    const store = createDeviceStore(backend, 'mainnet');
    store.writeContacts(CONTACTS, NETWORK);
    await store.write('rpc', { mode: 'default' });
    // What a later app with another STORE_VERSION would find: the wallet's records unread, the contacts as they are.
    for (const k of backend.keys()) {
      if (k !== KEY) backend.set(k, JSON.stringify({ v: STORE_VERSION + 1, data: JSON.parse(backend.get(k)!).data }));
    }
    expect(await store.read('rpc')).toBeNull();
    expect(store.readContacts(NETWORK)).toEqual(CONTACTS);
    await store.clear();
    expect(backend.get(key('rpc'))).toBeNull();
    expect(store.readContacts(NETWORK)).toEqual(CONTACTS);
  });

  it('never overwrite a stored list this app cannot read', () => {
    for (const unreadable of [
      contactsJson(CONTACTS, NETWORK).replace('"version":1', '"version":2'),
      '{"format":"manatee-contacts",',
      contactsJson(CONTACTS, TESTNET.networkPassphrase),
    ]) {
      const backend = memoryBackend({ [KEY]: unreadable });
      const store = createDeviceStore(backend, 'mainnet');
      expect(store.readContacts(NETWORK)).toBe('unreadable');
      expect(() => store.writeContacts(CONTACTS, NETWORK)).toThrow();
      expect(() => store.writeContacts([], NETWORK)).toThrow();
      expect(backend.get(KEY)).toBe(unreadable);
    }
  });

  it('refuse a contact that is not one', () => {
    const backend = memoryBackend();
    const store = createDeviceStore(backend, 'mainnet');
    expect(() => store.writeContacts([{ ...CONTACTS[0]!, name: ' Alice' }], NETWORK)).toThrow();
    expect(() => store.writeContacts([CONTACTS[0]!, { ...CONTACTS[0]!, name: 'Twin' }], NETWORK)).toThrow();
    expect(backend.dump()).toEqual({});
  });
});

const key = (name: string) => `manatee-wallet:mainnet:${name}`;
