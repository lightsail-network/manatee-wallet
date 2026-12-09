// The one thing the SDK keeps: the connected address, in the site's own
// localStorage under one key, per wallet site. Nothing else is read or written.

import { isAccount, isAddress, isRecord } from './protocol.js';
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

function readAll(store: Storage): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(store.getItem(STORAGE_KEY) ?? '{}');
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** The address remembered for this wallet site, or null. */
export function recall(walletOrigin: string): GetAddressResult | null {
  const store = storage();
  if (!store) return null;
  const entry = readAll(store)[walletOrigin];
  if (!isRecord(entry) || !isAddress(entry.address)) return null;
  if (entry.sourceAccount !== undefined && !isAccount(entry.sourceAccount)) return null;
  return entry.sourceAccount === undefined ? { address: entry.address } : { address: entry.address, sourceAccount: entry.sourceAccount };
}

/** Remembers the address for this wallet site, or forgets it (null). */
export function remember(walletOrigin: string, value: GetAddressResult | null): void {
  const store = storage();
  if (!store) return;
  const all = readAll(store);
  if (value) all[walletOrigin] = value;
  else delete all[walletOrigin];
  try {
    if (Object.keys(all).length === 0) store.removeItem(STORAGE_KEY);
    else store.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Full or refused: the next getAddress asks the wallet again.
  }
}
