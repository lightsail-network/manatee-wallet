/**
 * The network's configuration as the wallet reads it: how long a temporary
 * entry is kept at least, and an answer without it treated as one that makes
 * no sense (a network failure), never as a number.
 */
import { describe, expect, it } from 'vitest';
import { xdr } from '@stellar/stellar-sdk/base';
import { type ChainConfig, type FetchLike, NetworkError, RpcClient, readMinTemporaryTtl } from '../../src/index.ts';

/** The state archival setting's entry, as `getLedgerEntries` gives it. */
function stateArchival(minTemporaryTtl: number): string {
  return (xdr.LedgerEntryData as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } })
    .fromXdrObject({
      type: 8,
      configSetting: {
        configSettingID: 10,
        stateArchivalSettings: {
          maxEntryTtl: 3_110_400,
          minTemporaryTtl,
          minPersistentTtl: 120_960,
          persistentRentRateDenominator: 1_215n,
          tempRentRateDenominator: 2_430n,
          maxEntriesToArchive: 1_000,
          liveSorobanStateSizeWindowSampleSize: 30,
          liveSorobanStateSizeWindowSamplePeriod: 64,
          evictionScanSize: 100_000,
          startingEvictionScanLevel: 7,
        },
      },
    })
    .toXDR('base64');
}

/** A configuration with one RPC that answers `getLedgerEntries` with these entries; the keys asked for are kept. */
function config(entries: { xdr: string }[] | (() => never)) {
  const asked: string[][] = [];
  const fetch: FetchLike = async (_url, init) => {
    const body = JSON.parse(init.body) as { id: number; method: string; params: { keys: string[] } };
    asked.push(body.params.keys);
    if (typeof entries === 'function') entries();
    const list = (entries as { xdr: string }[]).map((e) => ({ key: body.params.keys[0], lastModifiedLedgerSeq: 1, ...e }));
    return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { entries: list, latestLedger: 1000 } }) };
  };
  return { cfg: { rpc: new RpcClient({ url: 'http://fake', fetch }) } as unknown as ChainConfig, asked };
}

describe('readMinTemporaryTtl', () => {
  it('reads minTemporaryTTL from the state archival setting, in one request for that entry', async () => {
    const { cfg, asked } = config([{ xdr: stateArchival(720) }]);
    expect(await readMinTemporaryTtl(cfg)).toBe(720);
    expect(asked).toHaveLength(1);
    const key = xdr.LedgerKey.fromXDR(asked[0]?.[0] as string, 'base64').toXdrObject() as unknown as { type: number; configSetting: { configSettingId: number } };
    expect(key).toEqual({ type: 8, configSetting: { configSettingId: 10 } });
    expect(await readMinTemporaryTtl(config([{ xdr: stateArchival(17_280) }]).cfg)).toBe(17_280);
  });

  it('treats an answer without it as a network failure', async () => {
    const other = (xdr.LedgerEntryData as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } }).fromXdrObject({ type: 8, configSetting: { configSettingID: 0, contractMaxSizeBytes: 65_536 } }).toXDR('base64');
    for (const entries of [[], [{ xdr: 'not xdr' }], [{ xdr: other }], [{ xdr: stateArchival(0) }]]) {
      await expect(readMinTemporaryTtl(config(entries).cfg), JSON.stringify(entries)).rejects.toBeInstanceOf(NetworkError);
    }
    const down = config(() => {
      throw new TypeError('fetch failed');
    });
    await expect(readMinTemporaryTtl(down.cfg)).rejects.toBeInstanceOf(NetworkError);
  });
});
