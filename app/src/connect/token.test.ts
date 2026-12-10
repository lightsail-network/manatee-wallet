import { describe, expect, it, vi } from 'vitest';
import {
  type ScVal,
  encodeAccountAddress,
  encodeContractAddress,
  encodeMuxedAccountAddress,
  encodeMuxedContractAddress,
  scvAddress,
  scvI128,
  scvString,
  scvU32,
} from '@manatee/core';
import { type KnownAssets, type TokenAsset, about, amountSize, readTokenCall, tokenAssetOf, tokenView } from './token';

const WALLET = encodeContractAddress(new Uint8Array(32).fill(1));
const TOKEN = encodeContractAddress(new Uint8Array(32).fill(2));
const VAULT = encodeContractAddress(new Uint8Array(32).fill(3));
const ALICE = encodeAccountAddress(new Uint8Array(32).fill(4));
const BOB = encodeAccountAddress(new Uint8Array(32).fill(5));
const M = encodeMuxedAccountAddress(new Uint8Array(32).fill(4), 20481337n);
const W = encodeMuxedContractAddress(new Uint8Array(32).fill(3), 7n);
const LATEST = 1_000;

const read = (fn: string, args: ScVal[]) => readTokenCall({ contract: TOKEN, fn, args }, WALLET, LATEST);
const addr = (a: string) => scvAddress(a);
const muxed = (a: string): ScVal => ({ type: 'address', value: a.startsWith('M') ? { type: 'muxedAccount', publicKey: new Uint8Array(32).fill(4), id: 20481337n } : { type: 'muxedContract', contractId: new Uint8Array(32).fill(3), id: 7n } });

describe('readTokenCall', () => {
  it('reads each of the five functions with exactly their arguments', () => {
    expect(read('transfer', [addr(WALLET), addr(ALICE), scvI128(25n)])).toEqual({ fn: 'transfer', contract: TOKEN, from: WALLET, to: { address: ALICE, muxed: null }, amount: 25n });
    expect(read('approve', [addr(WALLET), addr(VAULT), scvI128(5n), scvU32(LATEST + 1)])).toEqual({ fn: 'approve', contract: TOKEN, from: WALLET, spender: VAULT, amount: 5n, liveUntilLedger: LATEST + 1 });
    expect(read('burn', [addr(WALLET), scvI128(12n)])).toEqual({ fn: 'burn', contract: TOKEN, from: WALLET, amount: 12n });
    expect(read('transfer_from', [addr(WALLET), addr(BOB), addr(ALICE), scvI128(15n)])).toEqual({ fn: 'transfer_from', contract: TOKEN, spender: WALLET, from: BOB, to: ALICE, amount: 15n });
    expect(read('burn_from', [addr(WALLET), addr(BOB), scvI128(15n)])).toEqual({ fn: 'burn_from', contract: TOKEN, spender: WALLET, from: BOB, amount: 15n });
  });

  it('reads a muxed address as transfer’s `to`, with its account or contract and its ID', () => {
    expect(read('transfer', [addr(WALLET), muxed(M), scvI128(1n)])).toMatchObject({ to: { address: M, muxed: { base: ALICE, id: 20481337n, kind: 'M' } } });
    expect(read('transfer', [addr(WALLET), muxed(W), scvI128(1n)])).toMatchObject({ to: { address: W, muxed: { base: VAULT, id: 7n, kind: 'W' } } });
  });

  it('leaves any other function, count or type of arguments as it is', () => {
    expect(read('mint', [addr(WALLET), scvI128(1n)])).toBeNull();
    expect(read('balance', [addr(WALLET)])).toBeNull();
    expect(read('toString', [])).toBeNull();
    expect(read('transfer', [addr(WALLET), addr(ALICE)])).toBeNull();
    expect(read('transfer', [addr(WALLET), addr(ALICE), scvI128(1n), scvU32(1)])).toBeNull();
    expect(read('transfer', [addr(WALLET), addr(ALICE), { type: 'u128', value: 1n }])).toBeNull();
    expect(read('transfer', [addr(WALLET), scvString(ALICE), scvI128(1n)])).toBeNull();
    expect(read('approve', [addr(WALLET), addr(VAULT), scvI128(5n), { type: 'u64', value: 2000n }])).toBeNull();
    expect(read('burn', [scvI128(1n), addr(WALLET)])).toBeNull();
    expect(read('burn_from', [addr(WALLET), addr(BOB), scvI128(1n), scvI128(1n)])).toBeNull();
    // A claimable balance or a pool is not an address a token takes.
    expect(read('transfer', [addr(WALLET), { type: 'address', value: { type: 'liquidityPool', poolId: new Uint8Array(32) } }, scvI128(1n)])).toBeNull();
  });

  it('leaves a negative amount as it is', () => {
    expect(read('transfer', [addr(WALLET), addr(ALICE), scvI128(-1n)])).toBeNull();
    expect(read('approve', [addr(WALLET), addr(VAULT), scvI128(-1n), scvU32(LATEST + 10)])).toBeNull();
    expect(read('burn', [addr(WALLET), scvI128(-1n)])).toBeNull();
  });

  it('leaves an allowance that would end by the latest ledger as it is, unless it takes one away', () => {
    expect(read('approve', [addr(WALLET), addr(VAULT), scvI128(5n), scvU32(LATEST)])).toBeNull();
    expect(read('approve', [addr(WALLET), addr(VAULT), scvI128(5n), scvU32(0)])).toBeNull();
    expect(read('approve', [addr(WALLET), addr(VAULT), scvI128(0n), scvU32(0)])).toMatchObject({ amount: 0n, liveUntilLedger: 0 });
  });

  it('leaves a muxed address anywhere but transfer’s `to` as it is', () => {
    expect(read('transfer', [muxed(M), addr(ALICE), scvI128(1n)])).toBeNull();
    expect(read('approve', [addr(WALLET), muxed(W), scvI128(1n), scvU32(LATEST + 1)])).toBeNull();
    expect(read('burn', [muxed(M), scvI128(1n)])).toBeNull();
    expect(read('transfer_from', [addr(WALLET), addr(BOB), muxed(M), scvI128(1n)])).toBeNull();
    expect(read('burn_from', [addr(WALLET), muxed(M), scvI128(1n)])).toBeNull();
  });

  it('leaves spending an allowance given to another address as it is', () => {
    expect(read('transfer_from', [addr(VAULT), addr(BOB), addr(ALICE), scvI128(1n)])).toBeNull();
    expect(read('burn_from', [addr(VAULT), addr(BOB), scvI128(1n)])).toBeNull();
  });
});

const USDC: TokenAsset = { code: 'USDC', icon: 'USDC.svg', domain: 'circle.com', issuer: null };
const view = (fn: string, args: ScVal[], latest = LATEST) => {
  const call = readTokenCall({ contract: TOKEN, fn, args }, WALLET, latest);
  if (!call) throw new Error('not a token call');
  return tokenView(call, USDC, WALLET, latest);
};

describe('tokenView', () => {
  it('sends from the wallet: the amount, then where it goes', () => {
    const v = view('transfer', [addr(WALLET), addr(ALICE), scvI128(2_500_000_000n)]);
    expect(v).toMatchObject({ title: 'send', asset: USDC, amount: { kind: 'exact', stroops: 2_500_000_000n }, expires: null, names: ['from', 'to', 'amount'], line: { word: 'to', address: ALICE } });
    expect(v.parts).toEqual([{ role: 'to', address: { address: ALICE, muxed: null }, mine: false }]);
  });

  it('transfers from another address: the title says so, and From is shown', () => {
    const v = view('transfer', [addr(BOB), addr(WALLET), scvI128(1n)]);
    expect(v.title).toBe('transfer');
    expect(v.parts.map((p) => [p.role, p.address.address, p.mine])).toEqual([
      ['from', BOB, false],
      ['to', WALLET, true],
    ]);
  });

  it('keeps a muxed `to` whole, with what it is made of', () => {
    const v = view('transfer', [addr(WALLET), muxed(M), scvI128(1n)]);
    expect(v.parts).toEqual([{ role: 'to', address: { address: M, muxed: { base: ALICE, id: 20481337n, kind: 'M' } }, mine: false }]);
    expect(v.line).toEqual({ word: 'to', address: M });
  });

  it('allows spending up to an amount, with the spender and about when it ends', () => {
    const v = view('approve', [addr(WALLET), addr(VAULT), scvI128(5_000_000_000n), scvU32(LATEST + 518_400)]);
    expect(v).toMatchObject({ title: 'allow', amount: { kind: 'up-to', stroops: 5_000_000_000n }, expires: { unit: 'day', count: 30 }, line: { word: 'for', address: VAULT } });
    expect(v.parts.map((p) => p.role)).toEqual(['spender']);
    expect(v.names).toEqual(['from', 'spender', 'amount', 'live_until_ledger']);
  });

  it('allows spending without a limit above what any classic balance can hold', () => {
    expect(view('approve', [addr(WALLET), addr(VAULT), scvI128(2n ** 63n - 1n), scvU32(LATEST + 1)]).amount).toEqual({ kind: 'up-to', stroops: 2n ** 63n - 1n });
    expect(view('approve', [addr(WALLET), addr(VAULT), scvI128(2n ** 63n), scvU32(LATEST + 1)]).amount).toEqual({ kind: 'unlimited' });
    expect(view('approve', [addr(WALLET), addr(VAULT), scvI128(2n ** 127n - 1n), scvU32(LATEST + 1)]).amount).toEqual({ kind: 'unlimited' });
  });

  it('removes an allowance: no amount, no expiry', () => {
    const v = view('approve', [addr(WALLET), addr(VAULT), scvI128(0n), scvU32(LATEST)]);
    expect(v).toMatchObject({ title: 'remove', amount: null, expires: null, line: { word: 'for', address: VAULT } });
  });

  it('shows From for an allowance from another address', () => {
    expect(view('approve', [addr(BOB), addr(VAULT), scvI128(1n), scvU32(LATEST + 1)]).parts.map((p) => p.role)).toEqual(['from', 'spender']);
  });

  it('burns: the asset and amount; From only when it is not the wallet', () => {
    expect(view('burn', [addr(WALLET), scvI128(1_200_000_000n)])).toMatchObject({ title: 'burn', amount: { kind: 'exact', stroops: 1_200_000_000n }, parts: [], line: null });
    expect(view('burn', [addr(BOB), scvI128(1n)]).parts.map((p) => p.role)).toEqual(['from']);
  });

  it('spends an allowance the wallet was given: From and To, or From for a burn', () => {
    const t = view('transfer_from', [addr(WALLET), addr(BOB), addr(WALLET), scvI128(1_500_000_000n)]);
    expect(t).toMatchObject({ title: 'transfer', line: { word: 'to', address: WALLET }, names: ['spender', 'from', 'to', 'amount'] });
    expect(t.parts.map((p) => [p.role, p.mine])).toEqual([
      ['from', false],
      ['to', true],
    ]);
    const b = view('burn_from', [addr(WALLET), addr(BOB), scvI128(1n)]);
    expect(b).toMatchObject({ title: 'burn', line: null, names: ['spender', 'from', 'amount'] });
    expect(b.parts.map((p) => p.role)).toEqual(['from']);
  });
});

describe('about', () => {
  it('says how long in the unit that reads best, never less than 1', () => {
    expect(about(0)).toEqual({ unit: 'minute', count: 1 });
    expect(about(25 * 60)).toEqual({ unit: 'minute', count: 25 });
    expect(about(89 * 60)).toEqual({ unit: 'minute', count: 89 });
    expect(about(90 * 60)).toEqual({ unit: 'hour', count: 2 });
    expect(about(20 * 3600)).toEqual({ unit: 'hour', count: 20 });
    expect(about(36 * 3600)).toEqual({ unit: 'day', count: 2 });
    expect(about(518_400 * 5)).toEqual({ unit: 'day', count: 30 });
    expect(about(60 * 86400)).toEqual({ unit: 'month', count: 2 });
    expect(about(3_110_400 * 5)).toEqual({ unit: 'month', count: 6 });
  });
});

describe('amountSize', () => {
  it('steps the type down as the amount grows', () => {
    expect(amountSize('250.00')).toBe('l');
    expect(amountSize('12,345,678.00')).toBe('m');
    expect(amountSize('1,234,567,890.12')).toBe('s');
    expect(amountSize('1,234,567,890.1234567')).toBe('xs');
    expect(amountSize('17,014,118,346,046,923,173,168,730,371,588.4105727')).toBe('xxs');
  });
});

describe('tokenAssetOf', () => {
  const ISSUER = encodeAccountAddress(new Uint8Array(32).fill(9));
  const XLM_TOKEN = encodeContractAddress(new Uint8Array(32).fill(7));
  const known: KnownAssets = {
    nativeToken: XLM_TOKEN,
    xlm: { code: 'XLM', icon: 'XLM.png', domain: 'Stellar' },
    listed: [{ code: 'USDC', domain: 'circle.com', contract: TOKEN, icon: 'USDC.svg' }],
  };

  it('knows XLM and the listed assets without asking the network', async () => {
    const readAsset = vi.fn();
    expect(await tokenAssetOf(XLM_TOKEN, known, readAsset)).toEqual({ code: 'XLM', icon: 'XLM.png', domain: 'Stellar', issuer: null });
    expect(await tokenAssetOf(TOKEN, known, readAsset)).toEqual(USDC);
    expect(readAsset).not.toHaveBeenCalled();
  });

  it('takes another Stellar Asset Contract the network proves, with its issuer and no domain', async () => {
    expect(await tokenAssetOf(VAULT, known, async () => ({ code: 'CORAL', issuer: ISSUER }))).toEqual({ code: 'CORAL', icon: null, domain: null, issuer: ISSUER });
  });

  it('shows the call as it is when nothing is proven, the read fails, or it takes too long', async () => {
    expect(await tokenAssetOf(VAULT, known, async () => null)).toBeNull();
    // XLM's contract is the configuration's: "native" for another address proves nothing.
    expect(await tokenAssetOf(VAULT, known, async () => 'native')).toBeNull();
    expect(await tokenAssetOf(VAULT, known, () => Promise.reject(new Error('RPC down')))).toBeNull();
    expect(await tokenAssetOf(VAULT, known, () => {
      throw new Error('sync');
    })).toBeNull();
    vi.useFakeTimers();
    const slow = tokenAssetOf(VAULT, known, () => new Promise(() => undefined), 4_000);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await slow).toBeNull();
    vi.useRealTimers();
  });
});
