// What a call does to the wallet's tokens: amounts that leave from what the
// wallet signs, amounts that come in from the trial run, and nothing hidden
// that the rows above do not say.

import { describe, expect, it } from 'vitest';
import type { TokenEvent, TracedCall } from '@manatee/chain';
import { type ScVal, encodeContractAddress, scvAddress, scvI128, scvU32, scvVec } from '@manatee/core';
import { type EffectsInput, effectsOf, touchedTokens } from './changes';
import type { TokenAsset } from './token';

const C = (n: number) => encodeContractAddress(new Uint8Array(32).fill(n));
const [WALLET, ROUTER, POOL, XLM, USDC, ODD] = [C(1), C(2), C(3), C(4), C(5), C(6)];
const LEDGER = 1000;
const asset = (code: string): TokenAsset => ({ code, icon: null, domain: 'x.example', issuer: null });
const KNOWN = new Map([[XLM, asset('XLM')], [USDC, asset('USDC')]]);

/** A real Stellar Asset Contract of an asset anyone issued, with a listed one's code. */
const FAKE = C(7);
const fake: TokenAsset = { code: 'USDC', icon: null, domain: null, issuer: 'GAVPGKMD7GFEV5RTGGSUMP277QYSW4RMXXM24F23RTZCU3B2NUF6FNJE' };

const call = (contract: string, fn: string, ...args: ScVal[]) => ({ contract, fn, args });
const at = (depth: number, c: ReturnType<typeof call>): TracedCall => ({ ...c, depth });
const moved = (contract: string, from: string | null, to: string | null, amount: bigint): TokenEvent => ({ contract, from, to, amount });
const transfer = (token: string, from: string, to: string, n: bigint) => call(token, 'transfer', scvAddress(from), scvAddress(to), scvI128(n));
const ROOT = call(ROUTER, 'swap', scvI128(1n));

function effects(signed: ReturnType<typeof call>[], calls: TracedCall[] | null, tokenEvents: TokenEvent[] = []) {
  const input: EffectsInput = { signed, trace: { calls, tokenEvents }, wallet: WALLET, latestLedger: LEDGER };
  return effectsOf(input, new Map(touchedTokens(input, (c) => KNOWN.has(c)).map((c) => [c, c === FAKE ? fake : (KNOWN.get(c) ?? null)])), (c) => KNOWN.get(c)?.code ?? null);
}
const rows = (e: ReturnType<typeof effects>) => e.changes.map((c) => [c.asset?.code ?? null, c.amount, c.estimated]);

describe('token changes', () => {
  const pay = transfer(XLM, WALLET, POOL, 250n);

  it('a swap: what leaves as signed, what comes in estimated, the signed transfer marked inside', () => {
    const e = effects([ROOT, pay], [at(0, pay), at(0, transfer(USDC, POOL, WALLET, 28n)), at(0, call(USDC, 'balance', scvAddress(POOL)))], [moved(USDC, POOL, WALLET, 28n), moved(XLM, WALLET, POOL, 250n)]);
    expect(rows(e)).toEqual([
      ['XLM', -250n, false],
      ['USDC', 28n, true],
    ]);
    expect(e.inside.map((c) => [c.call.fn, c.approved, c.mine, c.code])).toEqual([
      ['transfer', true, true, 'XLM'],
      ['transfer', false, true, 'USDC'],
      ['balance', false, false, 'USDC'],
    ]);
    expect(e.inner).toEqual([]);
  });

  it('trusts the signature, not the trial run, for what leaves', () => {
    // The trial run moved less than the wallet signs for.
    expect(rows(effects([ROOT, pay], [at(0, pay)], [moved(XLM, WALLET, POOL, 1n)]))).toEqual([['XLM', -250n, false]]);
    // Change given back is a row of its own.
    expect(rows(effects([ROOT, pay], [at(0, pay)], [moved(XLM, WALLET, POOL, 250n), moved(XLM, POOL, WALLET, 10n)]))).toEqual([
      ['XLM', -250n, false],
      ['XLM', 10n, true],
    ]);
  });

  it('shows what leaves without a signature, under an earlier allowance, as estimated', () => {
    expect(rows(effects([], [], [moved(USDC, WALLET, POOL, 7n)]))).toEqual([['USDC', -7n, true]]);
  });

  it('nets what comes and goes, and leaves out what stays the wallet’s or is not the wallet’s', () => {
    expect(rows(effects([], [], [moved(USDC, POOL, WALLET, 5n), moved(USDC, WALLET, POOL, 5n), moved(XLM, WALLET, WALLET, 9n), moved(XLM, POOL, ROUTER, 9n)]))).toEqual([]);
  });

  it('marks a token it cannot verify, and keeps a signed call on it in view', () => {
    const odd = transfer(ODD, WALLET, POOL, 3n);
    const e = effects([ROOT, odd], [at(0, odd)], [moved(ODD, WALLET, POOL, 3n)]);
    expect(rows(e)).toEqual([[null, -3n, false]]);
    expect(e.inner.map((c) => c.fn)).toEqual(['transfer']);
  });

  it('does not let a flood of made-up tokens push out what the wallet signs', () => {
    const flood = Array.from({ length: 50 }, (_, i) => moved(C(100 + i), null, WALLET, 1n));
    const e = effects([ROOT, pay], [at(0, pay)], flood);
    expect(rows(e)[0]).toEqual(['XLM', -250n, false]);
    // None is dropped unseen: the page says how many there are.
    expect(e.changes).toHaveLength(51);
  });

  it('nor what leaves under an earlier allowance, listed or not', () => {
    const flood = Array.from({ length: 50 }, (_, i) => moved(C(100 + i), null, WALLET, 1n));
    const e = effects([], [], [...flood, moved(USDC, WALLET, POOL, 7n), moved(FAKE, WALLET, POOL, 8n)]);
    expect(e.changes.filter((c) => c.amount < 0n).map((c) => [c.contract, c.amount])).toEqual([
      [USDC, -7n],
      [FAKE, -8n],
    ]);
  });

  it('shows what leaves whatever else the call does: decoys that cancel out, or more that leave', () => {
    const back = Array.from({ length: 8 }, (_, i) => [moved(C(100 + i), WALLET, POOL, 1n), moved(C(100 + i), POOL, WALLET, 1n)]).flat();
    expect(rows(effects([], [], [...back, moved(ODD, WALLET, POOL, 1000n)]))).toEqual([[null, -1000n, true]]);
    const leaving = Array.from({ length: 20 }, (_, i) => moved(C(100 + i), WALLET, POOL, 1n));
    expect(effects([], [], [...leaving, moved(ODD, WALLET, POOL, 1000n)]).changes.at(-1)).toMatchObject({ contract: ODD, amount: -1000n });
  });

  it('asks about a few unlisted tokens at most, the ones that leave first; listed ones always', () => {
    const coming = Array.from({ length: 20 }, (_, i) => moved(C(100 + i), null, WALLET, 1n));
    const input: EffectsInput = { signed: [], trace: { calls: [], tokenEvents: [...coming, moved(ODD, WALLET, POOL, 5n), moved(USDC, null, WALLET, 1n)] }, wallet: WALLET, latestLedger: LEDGER };
    const asked = touchedTokens(input, (c) => KNOWN.has(c));
    expect(asked).toHaveLength(9);
    expect(asked.slice(0, 2)).toEqual([USDC, ODD]);
  });

  it('never goes by the code of an asset it does not list', () => {
    const e = effects([], [at(0, call(FAKE, 'mint', scvAddress(WALLET), scvI128(9n)))], [moved(FAKE, null, WALLET, 9n)]);
    expect(e.changes[0]?.asset?.issuer).toBe(fake.issuer);
    expect(e.inside[0]?.code).toBeNull();
  });
});

describe('what stays in view', () => {
  it('an allowance inside: shown as one, and not again below', () => {
    const approve = call(USDC, 'approve', scvAddress(WALLET), scvAddress(ROUTER), scvI128(500n), scvU32(LEDGER + 17_280));
    const e = effects([ROOT, approve], [at(0, approve)]);
    expect(e.changes).toEqual([]);
    expect(e.allowances).toMatchObject([{ title: 'allow', asset: { code: 'USDC' }, amount: { kind: 'up-to', stroops: 500n } }]);
    expect(e.inner).toEqual([]);
  });

  it('a signed call the wallet cannot read', () => {
    const odd = call(POOL, 'delegate', scvAddress(WALLET), scvAddress(ROUTER));
    const e = effects([ROOT, odd], [at(0, odd)]);
    expect(e.inner.map((c) => c.fn)).toEqual(['delegate']);
    expect(e.inside[0]?.approved).toBe(true);
  });

  it('a signed transfer that moves nothing out: to the wallet itself, or of zero', () => {
    const nothing = [transfer(XLM, WALLET, WALLET, 5n), transfer(XLM, WALLET, POOL, 0n)];
    const e = effects([ROOT, ...nothing], nothing.map((c) => at(0, c)));
    expect(e.changes).toEqual([]);
    expect(e.inner.map((c) => c.fn)).toEqual(['transfer', 'transfer']);
  });

  it('every signed call, when the trial run does not tell the calls inside or does not have it', () => {
    const pay = transfer(XLM, WALLET, POOL, 250n);
    for (const calls of [null, [at(0, transfer(XLM, WALLET, POOL, 251n))], Array.from({ length: 201 }, () => at(0, pay))]) {
      const e = effects([ROOT, pay], calls);
      expect(e.inner.map((c) => c.fn)).toEqual(['transfer']);
      expect(rows(e)).toEqual([['XLM', -250n, false]]);
    }
  });

  it('marks as many calls as are signed, not every one that looks the same, and finds one with a single list', () => {
    const pay = transfer(XLM, WALLET, POOL, 5n);
    expect(effects([ROOT, pay], [at(0, pay), at(0, pay)]).inside.map((c) => c.approved)).toEqual([true, false]);
    const many = call(POOL, 'many', scvVec([scvU32(1), scvU32(2)]));
    const traced = { ...call(POOL, 'many', scvU32(1), scvU32(2)), depth: 0 };
    const [row] = effects([ROOT, many], [traced]).inside;
    expect(row?.approved).toBe(true);
    expect(row?.call.args).toHaveLength(1);
  });
});
