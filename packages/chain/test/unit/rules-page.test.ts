/**
 * readRules halves its page when a read goes over a network limit, down to
 * one rule; a page of one that still fails is a failed read; a network error
 * is not a reason to halve. Against a fake RPC that refuses pages above a
 * size, built from the account-reads vectors.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type ScMapEntry, type ScVal, base64Decode, base64Encode, decodeScVal, encodeScVal, hexToBytes, scvMap, scvU32, scvVec } from '@manatee/core';
import { type ChainConfig, ContractCallError, type FetchLike, NetworkError, RpcClient, readRules } from '../../src/index.ts';

const vectors = JSON.parse(readFileSync(new URL('../../../../spec/vectors/account-reads.json', import.meta.url), 'utf8'));
const firstCase = vectors.cases[0];
const ACCOUNT: string = firstCase.account;
const PASSPHRASE: string = vectors.network_passphrase;
const LIMIT_ERROR = "the simulation read more than 400 ledger entries, the most a transaction's footprint may hold";

/** The vector's rule 0, as an ScVal, with its id changed. */
const ruleTemplate: ScVal = (() => {
  const page = decodeScVal(hexToBytes(firstCase.pages[0].rule_page_xdr_hex));
  const rules = page.type === 'map' ? page.value?.find((e) => e.key.type === 'symbol' && e.key.value === 'rules')?.val : undefined;
  const first = rules?.type === 'vec' ? rules.value?.[0] : undefined;
  if (!first) throw new Error('no rule in the vector');
  return first;
})();

function ruleWithId(id: number): ScVal {
  if (ruleTemplate.type !== 'map' || !ruleTemplate.value) throw new Error('rule is not a map');
  return scvMap(ruleTemplate.value.map((e): ScMapEntry => (e.key.type === 'symbol' && e.key.value === 'id' ? { key: e.key, val: scvU32(id) } : e)));
}

const sym = (s: string): ScVal => ({ type: 'symbol', value: s });

/** The (start, limit) arguments of the get_context_rules call in a transaction envelope's XDR. */
function pageArgs(envelope: Uint8Array): { start: number; limit: number } {
  const name = new TextEncoder().encode('get_context_rules');
  const at = envelope.findIndex((_, i) => name.every((b, j) => envelope[i + j] === b));
  if (at < 0) throw new Error('not a get_context_rules call');
  // The name is padded to 20 bytes; then the args: Vec length 2, SCV_U32 start, SCV_U32 limit.
  const view = new DataView(envelope.buffer, envelope.byteOffset + at + 20, 20);
  return { start: view.getUint32(8), limit: view.getUint32(16) };
}

/** An account of `count` rules whose RPC refuses pages of more than `maxPage` rules (or always, with `fail`). */
function fakeConfig(count: number, maxPage: number, options: { fail?: 'limit' | 'network'; smallUntil?: number } = {}) {
  const asked: number[] = [];
  const fetch: FetchLike = async (_url, init) => {
    const body = JSON.parse(String(init.body)) as { id: number; method: string; params: { transaction: string } };
    if (options.fail === 'network') throw new TypeError('fetch failed');
    const { start, limit } = pageArgs(base64Decode(body.params.transaction));
    asked.push(limit);
    const reply = (result: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) });
    const tooBig = options.smallUntil !== undefined ? start < options.smallUntil && limit > 1 : limit > maxPage;
    if (options.fail === 'limit' || tooBig) return reply({ error: LIMIT_ERROR, latestLedger: 1 });
    const end = Math.min(count, start + limit);
    const page = scvMap([
      { key: sym('end_id'), val: scvU32(count) },
      { key: sym('next_id'), val: scvU32(end) },
      { key: sym('rules'), val: scvVec(Array.from({ length: end - start }, (_, i) => ruleWithId(start + i))) },
    ]);
    return reply({ results: [{ xdr: base64Encode(encodeScVal(page)), auth: [] }], latestLedger: 1 });
  };
  const cfg = { rpc: new RpcClient({ url: 'x', fetch }), networkPassphrase: PASSPHRASE } as unknown as ChainConfig;
  return { cfg, asked };
}

describe('reading rules page by page', () => {
  it('reads 32 at a time when the network allows it', async () => {
    const { cfg, asked } = fakeConfig(40, 32);
    expect((await readRules(cfg, ACCOUNT)).map((r) => r.id)).toEqual(Array.from({ length: 40 }, (_, i) => i));
    expect(asked).toEqual([32, 32]);
  });

  it('halves the page after a read over a network limit, and keeps the smaller page for a while', async () => {
    const { cfg, asked } = fakeConfig(20, 5);
    expect((await readRules(cfg, ACCOUNT)).map((r) => r.id)).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect(asked).toEqual([32, 16, 8, 4, 4, 4, 4, 8, 4]);
  });

  it('grows the page again after small pages, back to 32', async () => {
    // Only rules 0 to 3 are large: pages over them must be small, later pages need not be.
    const { cfg, asked } = fakeConfig(200, 32, { smallUntil: 4 });
    expect((await readRules(cfg, ACCOUNT)).map((r) => r.id)).toEqual(Array.from({ length: 200 }, (_, i) => i));
    expect(asked.slice(-3)).toEqual([32, 32, 32]);
  });

  it('reports a page of one that still fails as a failed read, not an empty account', async () => {
    const { cfg, asked } = fakeConfig(3, 0, { fail: 'limit' });
    await expect(readRules(cfg, ACCOUNT)).rejects.toBeInstanceOf(ContractCallError);
    expect(asked).toEqual([32, 16, 8, 4, 2, 1]);
  });

  it('does not halve on a network error', async () => {
    const { cfg, asked } = fakeConfig(3, 32, { fail: 'network' });
    await expect(readRules(cfg, ACCOUNT)).rejects.toBeInstanceOf(NetworkError);
    expect(asked).toEqual([]);
  });
});
