// The device store: records by name, one set per network, each saved as
// {"v": STORE_VERSION, "data": …}. Reading tolerates anything: a record that
// is missing, unreadable, of another version or of the wrong shape reads as
// null. A newer version's record is left untouched for the newer app. So is an
// entry of a list that only a newer app knows (UNKNOWN_ENTRIES): it is not
// read, and is still there after a write.
//
// The contacts are kept apart: they are the person's own list, not the
// wallet's working state, and exist nowhere else. They are stored as the
// contacts document itself (spec/formats.md section 16), versioned by its own
// format version and never by STORE_VERSION, and a list this app cannot read
// is never overwritten.

import type { NetworkId } from '../../../config/networks';
import { contactsJson, readContactsJson, type Contact } from '../../../lib/contacts';
import { RECORD_CHECKS, UNKNOWN_ENTRIES } from './checks';
import { STORE_VERSION, type RecordName, type StoredRecords } from './records';

export interface DeviceStore {
  read<K extends RecordName>(name: K): Promise<StoredRecords[K] | null>;
  /** The same read, at once: for what must be known before anything else runs (the chosen endpoint). */
  readNow<K extends RecordName>(name: K): StoredRecords[K] | null;
  write<K extends RecordName>(name: K, value: StoredRecords[K]): Promise<void>;
  /** Entries only a newer app knows stay. */
  remove(name: RecordName): Promise<void>;
  /** Removes every record of this network. The contacts stay: they are the browser's, not a wallet's. */
  clear(): Promise<void>;
  /** The saved addresses; none when nothing is stored; 'unreadable' for a stored list this app cannot read (another format version, damaged), which stays as it is. */
  readContacts(networkPassphrase: string): Contact[] | 'unreadable';
  /** Replaces the saved addresses. Throws, changing nothing, when the stored list is unreadable or storage is blocked. */
  writeContacts(contacts: readonly Contact[], networkPassphrase: string): void;
}

/** Where the strings go: localStorage in the browser, a Map in tests. */
export interface KeyValueBackend {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
  keys(): string[];
}

const RECORD_NAMES: readonly RecordName[] = ['lastAccount', 'creation', 'submissions', 'operations', 'rpc', 'swapMargin', 'signedSwaps'];

export function createDeviceStore(backend: KeyValueBackend, network: NetworkId): DeviceStore {
  const prefix = `manatee-wallet:${network}:`;
  const key = (name: RecordName) => prefix + name;
  /** Not a record: the contacts document itself, outside the envelope. */
  const contactsKey = `${prefix}contacts`;

  /** What is stored under a name, if it is of this version. */
  function stored(name: RecordName): unknown {
    let text: string | null;
    try {
      text = backend.get(key(name));
    } catch {
      return null;
    }
    if (text === null) return null;
    let envelope: unknown;
    try {
      envelope = JSON.parse(text);
    } catch {
      return null;
    }
    if (typeof envelope !== 'object' || envelope === null || !('v' in envelope) || !('data' in envelope)) return null;
    return envelope.v === STORE_VERSION ? envelope.data : null;
  }

  /** Of what is stored, the entries only a newer app knows. */
  function unknownEntries(name: RecordName): unknown[] {
    const isUnknown = UNKNOWN_ENTRIES[name];
    const data = isUnknown ? stored(name) : null;
    return isUnknown && Array.isArray(data) ? data.filter(isUnknown) : [];
  }

  const store: DeviceStore = {
    async read<K extends RecordName>(name: K): Promise<StoredRecords[K] | null> {
      return store.readNow(name);
    },
    readNow<K extends RecordName>(name: K): StoredRecords[K] | null {
      const all = stored(name);
      const isUnknown = UNKNOWN_ENTRIES[name];
      const data: unknown = isUnknown && Array.isArray(all) ? all.filter((entry) => !isUnknown(entry)) : all;
      const check = RECORD_CHECKS[name];
      return check(data) ? data : null;
    },
    async write<K extends RecordName>(name: K, value: StoredRecords[K]): Promise<void> {
      if (!RECORD_CHECKS[name](value)) throw new Error(`refusing to store a malformed ${name} record`);
      const data = Array.isArray(value) ? [...(value as unknown[]), ...unknownEntries(name)] : value;
      backend.set(key(name), JSON.stringify({ v: STORE_VERSION, data }));
    },
    async remove(name: RecordName): Promise<void> {
      const unknown = unknownEntries(name);
      if (unknown.length > 0) backend.set(key(name), JSON.stringify({ v: STORE_VERSION, data: unknown }));
      else backend.delete(key(name));
    },
    async clear(): Promise<void> {
      for (const name of RECORD_NAMES) backend.delete(key(name));
    },
    readContacts(networkPassphrase: string): Contact[] | 'unreadable' {
      let text: string | null;
      try {
        text = backend.get(contactsKey);
      } catch {
        return [];
      }
      if (text === null) return [];
      const read = readContactsJson(text, networkPassphrase);
      return read.ok ? read.contacts : 'unreadable';
    },
    writeContacts(contacts: readonly Contact[], networkPassphrase: string): void {
      if (store.readContacts(networkPassphrase) === 'unreadable') throw new Error('refusing to overwrite contacts this app cannot read');
      const text = contactsJson(contacts, networkPassphrase);
      // Written only if it reads back: a list that would not is never stored.
      const check = readContactsJson(text, networkPassphrase);
      if (!check.ok || check.contacts.length !== contacts.length) throw new Error('refusing to store malformed contacts');
      if (contacts.length) backend.set(contactsKey, text);
      else backend.delete(contactsKey);
    },
  };
  return store;
}

/** In memory, for tests. */
export function memoryBackend(initial: Record<string, string> = {}): KeyValueBackend & { dump(): Record<string, string> } {
  const map = new Map(Object.entries(initial));
  return {
    get: (k) => map.get(k) ?? null,
    set: (k, v) => void map.set(k, v),
    delete: (k) => void map.delete(k),
    keys: () => [...map.keys()],
    dump: () => Object.fromEntries(map),
  };
}

/**
 * The browser's localStorage. Chosen over IndexedDB: the records are a few
 * kilobytes, a synchronous read at start-up keeps resuming simple, and every
 * write is one key, so it is atomic without transactions. Both are wiped the
 * same way by the browser (Safari after seven days without a visit), which is
 * why nothing here is ever the only copy of anything that holds money.
 * Storage can be blocked: then writes throw and reads return nothing.
 */
export function localStorageBackend(given?: Storage): KeyValueBackend {
  // Reading window.localStorage itself throws where storage is blocked: then nothing is stored.
  let storage: Storage | null = given ?? null;
  if (!given) {
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
  }
  if (!storage) {
    return {
      get: () => null,
      set: () => {
        throw new Error('storage is blocked');
      },
      delete: () => undefined,
      keys: () => [],
    };
  }
  const s = storage;
  return {
    get: (k) => s.getItem(k),
    set: (k, v) => s.setItem(k, v),
    delete: (k) => {
      try {
        s.removeItem(k);
      } catch {
        // Nothing stored, nothing to remove.
      }
    },
    keys: () => Array.from({ length: s.length }, (_, i) => s.key(i)).filter((k): k is string => k !== null),
  };
}
