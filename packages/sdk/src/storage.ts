// What the SDK keeps, in the site's own localStorage, per wallet site: the
// connected address under one key, and each submitOperations record under a
// key of its own. Nothing else is read or written.

import { authorizationPattern, isAddress, isBase64, isHash, isLedger, isRecord, MAX_HASHES, MAX_OPERATIONS, OPERATIONS_TTL_MS } from './protocol.js';
import type { GetAddressResult } from './types.js';

export const STORAGE_KEY = 'manatee-wallet-sdk';

function storage(): Storage | null {
  try {
    return globalThis.window?.localStorage ?? null;
  } catch {
    // Storage turned off, or a sandboxed frame.
    return null;
  }
}

/**
 * The addresses remembered, per wallet site, each as its address alone: an
 * entry an older SDK wrote with more in it (a `sourceAccount`) is read as its
 * address, and written back so on the next write. An entry without a
 * readable address is dropped.
 */
function readAll(store: Storage): Record<string, GetAddressResult> {
  const all: Record<string, GetAddressResult> = {};
  try {
    const parsed: unknown = JSON.parse(store.getItem(STORAGE_KEY) ?? '{}');
    if (!isRecord(parsed)) return all;
    for (const [walletOrigin, entry] of Object.entries(parsed)) {
      if (isRecord(entry) && isAddress(entry.address)) all[walletOrigin] = { address: entry.address };
    }
  } catch {
    // Unreadable: nothing remembered.
  }
  return all;
}

/** The address remembered for this wallet site, or null. */
export function recall(walletOrigin: string): GetAddressResult | null {
  const store = storage();
  if (!store) return null;
  return readAll(store)[walletOrigin] ?? null;
}

/** Remembers the address for this wallet site, or forgets it (null). */
export function remember(walletOrigin: string, value: GetAddressResult | null): void {
  const store = storage();
  if (!store) return;
  const all = readAll(store);
  if (value) all[walletOrigin] = { address: value.address };
  else delete all[walletOrigin];
  try {
    if (Object.keys(all).length === 0) store.removeItem(STORAGE_KEY);
    else store.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Full or refused: the next getAddress asks the wallet again.
  }
}

// ---------- submitOperations records ----------

/** Each record under its own key: this prefix, the wallet site, a colon, the requestId. */
export const OPERATIONS_PREFIX = 'manatee-wallet-sdk-operations:';

export const operationsKey = (walletOrigin: string, requestId: string): string => `${OPERATIONS_PREFIX}${walletOrigin}:${requestId}`;

/**
 * The account's signed authorization in a submitOperations transaction, as
 * the wallet hands it over: what tells whether it was used, by any
 * transaction, and until when it can be.
 */
export interface Authorization {
  /** Base64 XDR of the LedgerKey of the nonce entry. */
  nonceKey: string;
  /** The last ledger the authorization can be used in. */
  expirationLedger: number;
  /** Read at a ledger no later than this, an absent nonce entry proves the authorization was never used. */
  conclusiveUntilLedger: number;
}

/**
 * The authorization as handed over, without anything else; null when it
 * cannot be read, or its nonce key is not the key of a nonce entry (the SDK
 * takes from it what to look for in an envelope).
 */
export function readAuthorization(value: unknown): Authorization | null {
  if (!isRecord(value)) return null;
  const { nonceKey, expirationLedger, conclusiveUntilLedger } = value;
  if (!isBase64(nonceKey) || !isLedger(expirationLedger) || !isLedger(conclusiveUntilLedger)) return null;
  if (authorizationPattern(nonceKey, expirationLedger) === null) return null;
  return { nonceKey, expirationLedger, conclusiveUntilLedger };
}

export const sameAuthorization = (a: Authorization, b: Authorization): boolean =>
  a.nonceKey === b.nonceKey && a.expirationLedger === b.expirationLedger && a.conclusiveUntilLedger === b.conclusiveUntilLedger;

/**
 * What the SDK knows of one submitOperations request: every hash that may be
 * the one applied, the ledgers it can be in (firstLedger <= L < maxLedger),
 * and the account's authorization when the call needed one. The final status
 * is added once learnt, so it is answered without asking the RPC again.
 */
export interface OperationsRecord {
  hashes: string[];
  firstLedger: number;
  maxLedger: number;
  authorization?: Authorization;
  /** Unix milliseconds. */
  createdAt: number;
  status?: 'success' | 'failed';
  /** With a final status: the transaction that applied the operations, or that failed on the ledger. */
  txHash?: string;
}

function readRecord(text: string | null): OperationsRecord | null {
  let value: unknown;
  try {
    value = text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const { hashes, firstLedger, maxLedger, authorization, createdAt, status, txHash } = value;
  if (!Array.isArray(hashes) || hashes.length === 0 || hashes.length > MAX_HASHES || !hashes.every(isHash)) return null;
  if (!isLedger(firstLedger) || !isLedger(maxLedger) || firstLedger >= maxLedger) return null;
  const auth = authorization === undefined ? undefined : readAuthorization(authorization);
  if (auth === null) return null;
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null;
  if (status !== undefined && status !== 'success' && status !== 'failed') return null;
  if (txHash !== undefined && (status === undefined || !isHash(txHash))) return null;
  const record: OperationsRecord = { hashes: [...hashes], firstLedger, maxLedger, createdAt };
  if (auth) record.authorization = auth;
  if (status === 'success' || status === 'failed') record.status = status;
  if (isHash(txHash)) record.txHash = txHash;
  return record;
}

/**
 * Where the records are. The site's localStorage when the page has one;
 * only a page without any (turned off, a sandboxed frame) keeps them in
 * memory, for its life, so the requestId handed out is still known.
 */
interface Shelf {
  keys(): string[];
  get(key: string): string | null;
  /** Throws when the value is not kept (storage full, or refused). */
  set(key: string, value: string): void;
  remove(key: string): void;
}

const memory = new Map<string, string>();

/** Only for tests: the records kept in memory go, as on a new page. */
export function resetOperationsMemory(): void {
  memory.clear();
}

function shelf(): Shelf {
  const store = storage();
  if (!store) {
    return {
      keys: () => [...memory.keys()],
      get: (key) => memory.get(key) ?? null,
      set: (key, value) => void memory.set(key, value),
      remove: (key) => void memory.delete(key),
    };
  }
  return {
    keys: () => {
      const keys: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key !== null) keys.push(key);
      }
      return keys;
    },
    get: (key) => store.getItem(key),
    set: (key, value) => store.setItem(key, value),
    remove: (key) => store.removeItem(key),
  };
}

const live = (record: OperationsRecord | null): OperationsRecord | null =>
  record && record.createdAt >= Date.now() - OPERATIONS_TTL_MS ? record : null;

function read(place: Shelf, key: string): OperationsRecord | null {
  try {
    return live(readRecord(place.get(key)));
  } catch {
    return null;
  }
}

const sameRecord = (a: OperationsRecord, b: OperationsRecord): boolean =>
  a.createdAt === b.createdAt && a.hashes.length === b.hashes.length && a.hashes.every((h, i) => h === b.hashes[i]);

/** Writes one record; true only once it reads back as written. */
function write(place: Shelf, key: string, record: OperationsRecord): boolean {
  const text = JSON.stringify(record);
  try {
    place.set(key, text);
    return place.get(key) === text;
  } catch {
    return false;
  }
}

/**
 * Makes room before a record is written: records past their time, or that
 * cannot be read, go; then, past MAX_OPERATIONS for this wallet site, those
 * with a final status, oldest first. A record without one is never removed
 * for the count: its requestId is kept as long as the operations can still
 * take effect, as SEP-43 asks.
 */
function trim(place: Shelf, walletOrigin: string, keep: string): void {
  try {
    const prefix = operationsKey(walletOrigin, '');
    const ours: { key: string; record: OperationsRecord }[] = [];
    for (const key of place.keys()) {
      if (!key.startsWith(OPERATIONS_PREFIX) || key === keep) continue;
      const record = read(place, key);
      if (!record) place.remove(key);
      else if (key.startsWith(prefix)) ours.push({ key, record });
    }
    const final = ours.filter(({ record }) => record.status !== undefined).sort((a, b) => a.record.createdAt - b.record.createdAt);
    for (const { key } of final.slice(0, Math.max(0, ours.length - (MAX_OPERATIONS - 1)))) place.remove(key);
  } catch {
    // Refused: the record is still written, or not, on its own.
  }
}

/** The record of this requestId for this wallet site, or null. */
export function recallOperations(walletOrigin: string, requestId: string): OperationsRecord | null {
  return read(shelf(), operationsKey(walletOrigin, requestId));
}

/**
 * Keeps a request's record. `previous`: the record this request kept before
 * (a rebuilt envelope), or null for its first. Written only over that same
 * record, without a final status, or where there is none; true only once it
 * is durably written, and only then may the wallet send the envelope.
 */
export function keepOperations(walletOrigin: string, requestId: string, record: OperationsRecord, previous: OperationsRecord | null): boolean {
  const place = shelf();
  const key = operationsKey(walletOrigin, requestId);
  const current = read(place, key);
  if (current && (!previous || !sameRecord(current, previous) || current.status !== undefined)) return false;
  trim(place, walletOrigin, key);
  return write(place, key, record);
}

/**
 * Adds the final status to the record it was learnt from: the same request
 * (createdAt) with the same hashes, and no status yet. Anything else is left.
 */
export function settleOperations(walletOrigin: string, requestId: string, from: OperationsRecord, status: 'success' | 'failed', txHash: string | undefined): void {
  const place = shelf();
  const key = operationsKey(walletOrigin, requestId);
  const current = read(place, key);
  if (!current || !sameRecord(current, from) || current.status !== undefined) return;
  current.status = status;
  if (txHash !== undefined) current.txHash = txHash;
  write(place, key, current);
}

/** Removes a request's own record, after an error: nothing was applied. Another request's is left. */
export function forgetOperations(walletOrigin: string, requestId: string, own: OperationsRecord): void {
  const place = shelf();
  const key = operationsKey(walletOrigin, requestId);
  const current = read(place, key);
  if (!current || !sameRecord(current, own)) return;
  try {
    place.remove(key);
  } catch {
    // Refused: it stays until its time is up, and its status tells.
  }
}
