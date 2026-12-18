/**
 * The network's limits on one transaction, read from its configuration
 * entries, and whether a prepared transaction stays within them. A
 * transaction over a limit is refused before it runs; this tells it apart
 * before anything is submitted (simulation catches only some limits). Also
 * how long the network keeps a temporary entry at least.
 */
import { ManateeError } from '@manatee/core';
import { TransactionBuilder, xdr } from '@stellar/stellar-sdk/base';
import type { ChainConfig } from './config.ts';
import { NetworkError } from './rpc.ts';
import type { TxRecord } from './tx.ts';

export interface TransactionLimits {
  readonly instructions: bigint;
  /** Entries read from disk: classic entries and archived ones being restored. */
  readonly diskReadEntries: number;
  readonly diskReadBytes: number;
  readonly writeEntries: number;
  readonly writeBytes: number;
  /** Every entry of the footprint; no limit on networks before protocol 23. */
  readonly footprintEntries: number;
  /** The envelope's size. */
  readonly sizeBytes: number;
}

/** `ConfigSettingId`s: contract compute, ledger cost, bandwidth, state archival, ledger cost extension. */
const COMPUTE = 1;
const LEDGER_COST = 2;
const BANDWIDTH = 5;
const STATE_ARCHIVAL = 10;
const LEDGER_COST_EXT = 15;

const configKey = (id: number): string =>
  (xdr.LedgerKey as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } }).fromXdrObject({ type: 8, configSetting: { configSettingId: id } }).toXDR('base64');

/** The current limits, in one `getLedgerEntries` request. */
export async function readTransactionLimits(cfg: ChainConfig): Promise<TransactionLimits> {
  const r = await cfg.rpc.getLedgerEntries([COMPUTE, LEDGER_COST, BANDWIDTH, LEDGER_COST_EXT].map(configKey));
  const settings = new Map<number, Record<string, unknown>>();
  for (const e of r.entries ?? []) {
    const data = xdr.LedgerEntryData.fromXDR(e.xdr, 'base64').toXdrObject() as unknown as { type: number; configSetting?: Record<string, unknown> };
    if (data.type === 8 && data.configSetting) settings.set(Number(data.configSetting['configSettingID']), data.configSetting);
  }
  const part = (id: number, name: string): Record<string, unknown> => {
    const v = settings.get(id)?.[name];
    if (typeof v !== 'object' || v === null) throw new ManateeError('invalid-value', `the network's ${name} settings cannot be read`);
    return v as Record<string, unknown>;
  };
  const num = (o: Record<string, unknown>, k: string): number => {
    const v = Number(o[k]);
    if (!Number.isSafeInteger(v) || v < 0) throw new ManateeError('invalid-value', `the network's ${k} is not a limit`);
    return v;
  };
  const compute = part(COMPUTE, 'contractCompute');
  const cost = part(LEDGER_COST, 'contractLedgerCost');
  const bandwidth = part(BANDWIDTH, 'contractBandwidth');
  const ext = settings.get(LEDGER_COST_EXT)?.['contractLedgerCostExt'] as Record<string, unknown> | undefined;
  return {
    instructions: BigInt(String(compute['txMaxInstructions'])),
    diskReadEntries: num(cost, 'txMaxDiskReadEntries'),
    diskReadBytes: num(cost, 'txMaxDiskReadBytes'),
    writeEntries: num(cost, 'txMaxWriteLedgerEntries'),
    writeBytes: num(cost, 'txMaxWriteBytes'),
    footprintEntries: ext === undefined ? Number.MAX_SAFE_INTEGER : num(ext, 'txMaxFootprintEntries'),
    sizeBytes: num(bandwidth, 'txMaxSizeBytes'),
  };
}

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

/** Whether a contract call's transaction stays within the limits. A classic transaction always does here. */
export function withinLimits(record: TxRecord, limits: TransactionLimits): boolean {
  const size = TransactionBuilder.fromXDR(record.envelope, record.networkPassphrase).toEnvelope().toXDR().length;
  if (size > limits.sizeBytes) return false;
  if (record.sorobanData === null) return true;
  const data = xdr.SorobanTransactionData.fromXDR(record.sorobanData, 'base64').toXdrObject();
  const { footprint } = data.resources;
  const archived = data.ext.v === 1 ? data.ext.resourceExt.archivedSorobanEntries.length : 0;
  // Contract data and code are kept in memory; other entries (accounts, trustlines) are read from disk.
  const onDisk = [...footprint.readOnly, ...footprint.readWrite].filter((k) => k.type !== 6 && k.type !== 7).length + archived;
  return (
    BigInt(data.resources.instructions) <= limits.instructions &&
    onDisk <= limits.diskReadEntries &&
    Number(data.resources.diskReadBytes) <= limits.diskReadBytes &&
    footprint.readWrite.length <= limits.writeEntries &&
    Number(data.resources.writeBytes) <= limits.writeBytes &&
    footprint.readOnly.length + footprint.readWrite.length <= limits.footprintEntries
  );
}
