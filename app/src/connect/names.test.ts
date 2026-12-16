import { describe, expect, it, vi } from 'vitest';
import type { ContractFunctions, FunctionInput } from '@manatee/chain';
import { type ScVal, encodeAccountAddress, encodeContractAddress, scvAddress, scvBool, scvBytes, scvI128, scvMap, scvSymbol, scvU32, scvVec, scvVoid } from '@manatee/core';
import { describeCall } from './describe';
import { argumentNamesOf, matchNames } from './names';
import { STELLAR_ASSET_FUNCTIONS } from './token';

const WALLET = encodeContractAddress(new Uint8Array(32).fill(1));
const CONTRACT = encodeContractAddress(new Uint8Array(32).fill(2));
const ALICE = encodeAccountAddress(new Uint8Array(32).fill(4));

const call = (fn: string, args: ScVal[]) => describeCall({ contract: CONTRACT, fn, args }, WALLET);
const fns = (fn: string, inputs: FunctionInput[]): ContractFunctions => new Map([[fn, inputs]]);
const input = (name: string, accepts: FunctionInput['accepts']): FunctionInput => ({ name, accepts });

const DEPOSIT = fns('deposit', [input('from', ['address']), input('amount', ['i128']), input('min_out', ['void', 'i128'])]);

describe('matchNames', () => {
  it('names every argument when the function, the count and every outer type fit', () => {
    expect(matchNames(DEPOSIT, call('deposit', [scvAddress(WALLET), scvI128(5n), scvI128(4n)]))).toEqual(['from', 'amount', 'min_out']);
    // An Option may be void.
    expect(matchNames(DEPOSIT, call('deposit', [scvAddress(WALLET), scvI128(5n), scvVoid]))).toEqual(['from', 'amount', 'min_out']);
    // Val fits anything; a struct is a map or a vec, a union a vec, an enum a u32.
    const any = fns('f', [input('a', 'any'), input('b', 'any'), input('order', ['map', 'vec']), input('kind', ['vec']), input('side', ['u32'])]);
    expect(matchNames(any, call('f', [scvBool(true), scvVec([]), scvMap([{ key: scvSymbol('a'), val: scvU32(1) }]), scvVec([scvSymbol('Limit')]), scvU32(1)]))).toEqual(['a', 'b', 'order', 'kind', 'side']);
  });

  it('leaves the whole call by position when anything does not fit', () => {
    const deposit = (args: ScVal[], f = DEPOSIT) => matchNames(f, call('deposit', args));
    const good = [scvAddress(WALLET), scvI128(5n), scvI128(4n)];
    // No such function, one argument more or fewer, one of another type.
    expect(matchNames(DEPOSIT, call('withdraw', good))).toBeNull();
    expect(deposit([...good, scvU32(1)])).toBeNull();
    expect(deposit(good.slice(0, 2))).toBeNull();
    expect(deposit([scvAddress(WALLET), scvU32(5), scvI128(4n)])).toBeNull();
    expect(deposit([scvBytes(new Uint8Array(32)), scvI128(5n), scvI128(4n)])).toBeNull();
    // A type the wallet does not read fits nothing.
    expect(deposit(good, fns('deposit', [input('from', ['address']), input('amount', ['i128']), input('r', [])]))).toBeNull();
  });

  it('shows only plain names: 1 to 30 letters, digits and underscores, else none at all', () => {
    const named = (name: string) => matchNames(fns('deposit', [input('from', ['address']), input(name, ['i128'])]), call('deposit', [scvAddress(WALLET), scvI128(1n)]));
    expect(named('a'.repeat(30))).toEqual(['from', 'a'.repeat(30)]);
    expect(named('Amount_2')).toEqual(['from', 'Amount_2']);
    for (const bad of ['', 'a'.repeat(31), 'to address', 'amount‮', 'from\n', 'mönt', 'a-b', '<b>', '​from', '�']) expect(named(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('the Stellar Asset Contract', () => {
  it('names its functions that change something as its built-in interface does', () => {
    expect(Object.fromEntries([...STELLAR_ASSET_FUNCTIONS].map(([fn, inputs]) => [fn, inputs.map((i) => `${i.name}:${String(i.accepts)}`)]))).toEqual({
      transfer: ['from:address', 'to:address', 'amount:i128'],
      approve: ['from:address', 'spender:address', 'amount:i128', 'live_until_ledger:u32'],
      burn: ['from:address', 'amount:i128'],
      transfer_from: ['spender:address', 'from:address', 'to:address', 'amount:i128'],
      burn_from: ['spender:address', 'from:address', 'amount:i128'],
      mint: ['to:address', 'amount:i128'],
      clawback: ['from:address', 'amount:i128'],
      set_admin: ['new_admin:address'],
      set_authorized: ['id:address', 'authorize:bool'],
      trust: ['addr:address'],
    });
  });

  it('is what a lookup that finds one uses', async () => {
    const mint = call('mint', [scvAddress(ALICE), scvI128(10n)]);
    expect(await argumentNamesOf(mint, async () => 'stellar-asset')).toEqual(['to', 'amount']);
    expect(await argumentNamesOf(call('balance', [scvAddress(ALICE)]), async () => 'stellar-asset')).toBeNull();
  });
});

describe('argumentNamesOf', () => {
  const deposit = call('deposit', [scvAddress(WALLET), scvI128(5n), scvVoid]);

  it('looks the call’s own contract up', async () => {
    const read = vi.fn(async () => DEPOSIT);
    expect(await argumentNamesOf(deposit, read)).toEqual(['from', 'amount', 'min_out']);
    expect(read).toHaveBeenCalledWith(CONTRACT);
  });

  it('gives null, never an error, for nothing found, a failure, or no answer in time', async () => {
    expect(await argumentNamesOf(deposit, async () => null)).toBeNull();
    expect(await argumentNamesOf(deposit, () => Promise.reject(new Error('network')))).toBeNull();
    expect(
      await argumentNamesOf(deposit, () => {
        throw new Error('at once');
      }),
    ).toBeNull();
    vi.useFakeTimers();
    const late = argumentNamesOf(deposit, () => new Promise(() => undefined), 4_000);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await late).toBeNull();
    vi.useRealTimers();
  });
});
