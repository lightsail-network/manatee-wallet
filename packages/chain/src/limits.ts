/** How long the network keeps a temporary entry at least, read from its configuration entries. */
import { xdr } from '@stellar/stellar-sdk/base';
import type { ChainConfig } from './config.ts';
import { NetworkError } from './rpc.ts';

/** The `ConfigSettingId` of the state archival settings. */
const STATE_ARCHIVAL = 10;

const configKey = (id: number): string =>
  (xdr.LedgerKey as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } }).fromXdrObject({ type: 8, configSetting: { configSettingId: id } }).toXDR('base64');

/**
 * The network's minimum lifetime of a temporary entry, in ledgers
 * (`minTemporaryTTL` of its state archival settings), in one
 * `getLedgerEntries` request. A used authorisation's nonce entry is
 * temporary: it stays readable at least this long after it was written. An
 * answer without it is a `NetworkError`, like any answer that makes no sense.
 */
export async function readMinTemporaryTtl(cfg: ChainConfig): Promise<number> {
  const r = await cfg.rpc.getLedgerEntries([configKey(STATE_ARCHIVAL)]);
  for (const e of r.entries ?? []) {
    let data: { type: number; configSetting?: { configSettingID?: unknown; stateArchivalSettings?: { minTemporaryTtl?: unknown } } };
    try {
      data = xdr.LedgerEntryData.fromXDR(e.xdr, 'base64').toXdrObject() as unknown as typeof data;
    } catch {
      continue;
    }
    if (data.type !== 8 || Number(data.configSetting?.configSettingID) !== STATE_ARCHIVAL) continue;
    const ttl = Number(data.configSetting?.stateArchivalSettings?.minTemporaryTtl);
    if (Number.isSafeInteger(ttl) && ttl > 0) return ttl;
  }
  throw new NetworkError('getLedgerEntries: the network’s minimum lifetime of a temporary entry cannot be read');
}
