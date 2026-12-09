import { describe, expect, it } from 'vitest';
import { encodeAccountAddress, encodeContractAddress, scAddressFromStrKey, scvAddress, scvBool, scvBytes, scvI128, scvMap, scvString, scvSymbol, scvU32, scvVec, scvVoid, type ScVal } from '@manatee/core';
import { TooLargeToShow, describeCall, describeInvocation, showText } from './describe';

const WALLET = encodeContractAddress(new Uint8Array(32).fill(1));
const OTHER = encodeContractAddress(new Uint8Array(32).fill(2));
const ACCOUNT = encodeAccountAddress(new Uint8Array(32).fill(3));

const one = (v: ScVal) => describeCall({ contract: OTHER, fn: 'f', args: [v] }, WALLET).args[0];

describe('describeCall', () => {
  it('shows each argument with its type and its raw value', () => {
    expect(one(scvI128(250_000_000n))).toEqual({ type: 'i128', value: { kind: 'text', text: '250000000' } });
    expect(one(scvU32(6))).toEqual({ type: 'u32', value: { kind: 'text', text: '6' } });
    expect(one(scvBool(true))).toEqual({ type: 'bool', value: { kind: 'text', text: 'true' } });
    expect(one(scvSymbol('swap'))).toEqual({ type: 'Symbol', value: { kind: 'text', text: 'swap' } });
    expect(one(scvVoid)).toEqual({ type: 'Void', value: { kind: 'none' } });
    expect(one({ type: 'i128', value: -170141183460469231731687303715884105728n })).toMatchObject({ value: { text: '-170141183460469231731687303715884105728' } });
    expect(one({ type: 'error', errorType: 0, code: 10 })).toMatchObject({ value: { text: 'Error(Contract, #10)' } });
    expect(one({ type: 'error', errorType: 9, code: 6 })).toMatchObject({ value: { text: 'Error(Auth, InvalidAction)' } });
  });

  it('names only the wallet’s own address; every other address is shown whole', () => {
    expect(one(scvAddress(WALLET))).toEqual({ type: 'Address', value: { kind: 'address', address: WALLET, mine: true } });
    expect(one(scvAddress(OTHER))).toEqual({ type: 'Address', value: { kind: 'address', address: OTHER, mine: false } });
    expect(one(scvAddress(ACCOUNT))).toMatchObject({ value: { address: ACCOUNT, mine: false } });
  });

  it('shows bytes as hex in groups of eight; a long string by its first two rows and its last; always with its length', () => {
    expect(one(scvBytes(new Uint8Array(32)))).toEqual({ type: 'Bytes', value: { kind: 'bytes', head: Array(8).fill('00000000'), tail: null, length: 32 } });
    expect(one(scvBytes(new Uint8Array(48)))?.value).toMatchObject({ head: Array(12).fill('00000000'), tail: null });
    const long = new Uint8Array(250).map((_, i) => i);
    const v = one(scvBytes(long))?.value;
    expect(v).toMatchObject({ kind: 'bytes', length: 250 });
    if (v?.kind !== 'bytes') throw new Error('not bytes');
    // Two rows of four groups, then the last row.
    expect(v.head).toHaveLength(8);
    expect(v.head[0]).toBe('00010203');
    expect(v.head[7]).toBe('1c1d1e1f');
    expect(v.tail).toEqual(['eaebeced', 'eeeff0f1', 'f2f3f4f5', 'f6f7f8f9']);
    expect(one(scvBytes(new Uint8Array(0)))?.value).toMatchObject({ kind: 'bytes', head: [], length: 0 });
  });

  it('nests vectors and maps, keeping order and types', () => {
    const v = one(scvVec([scvU32(1), scvAddress(WALLET)]));
    expect(v).toEqual({
      type: 'Vec',
      value: { kind: 'list', items: [{ type: 'u32', value: { kind: 'text', text: '1' } }, { type: 'Address', value: { kind: 'address', address: WALLET, mine: true } }] },
    });
    const m = one(scvMap([{ key: scvSymbol('amount'), val: scvI128(5n) }]));
    expect(m).toEqual({
      type: 'Map',
      value: { kind: 'map', entries: [{ key: { type: 'Symbol', value: { kind: 'text', text: 'amount' } }, value: { type: 'i128', value: { kind: 'text', text: '5' } }, name: 'amount' }] },
    });
  });

  it('names a map entry by a symbol or a short string key, and shows any other key as a value of its own', () => {
    const q = (t: string) => `${String.fromCodePoint(0x201c)}${t}${String.fromCodePoint(0x201d)}`;
    const names = (v: ScVal) => {
      const d = one(v)?.value;
      return d?.kind === 'map' ? d.entries.map((e) => e.name) : [];
    };
    expect(names(scvMap([{ key: scvString('note'), val: scvU32(1) }]))).toEqual([q('note')]);
    expect(names(scvMap([{ key: scvString('x'.repeat(40)), val: scvU32(1) }]))).toEqual([null]);
    expect(names(scvMap([{ key: scvU32(7), val: scvU32(1) }]))).toEqual([null]);
    expect(names(scvMap([{ key: scvAddress(OTHER), val: scvU32(1) }]))).toEqual([null]);
    expect(names(scvMap([{ key: scvVec([scvU32(1)]), val: scvU32(1) }]))).toEqual([null]);
    // A string key that would pass for something else is spelled out, still in quotation marks.
    expect(names(scvMap([{ key: { type: 'string', value: new TextEncoder().encode(`a${String.fromCodePoint(0x202e)}b`) }, val: scvU32(1) }]))).toEqual([q('a\\u{202e}b')]);
  });

  it('refuses values nested or numerous beyond what a person can check', () => {
    let deep: ScVal = scvU32(1);
    for (let i = 0; i < 20; i++) deep = scvVec([deep]);
    expect(() => one(deep)).toThrow(TooLargeToShow);
    const wide = scvVec(Array.from({ length: 5000 }, () => scvU32(1)));
    expect(() => one(wide)).toThrow(TooLargeToShow);
    let ok: ScVal = scvU32(1);
    for (let i = 0; i < 10; i++) ok = scvVec([ok]);
    expect(() => one(ok)).not.toThrow();
  });

  it('describes an invocation of an authorisation tree', () => {
    const call = describeInvocation({ function: { type: 'contractFn', contract: scAddressFromStrKey(OTHER), functionName: 'transfer', args: [scvAddress(WALLET)] }, subInvocations: [] }, WALLET);
    expect(call).toMatchObject({ contract: OTHER, fn: 'transfer', args: [{ value: { mine: true } }] });
  });
});

describe('showText', () => {
  it('marks a string for quotation marks, and spells out backslashes and the quotation marks themselves', () => {
    expect(showText(new TextEncoder().encode('hello "x" \\'))).toBe('hello "x" \\\\');
    const quotes = new TextEncoder().encode(`a${String.fromCodePoint(0x201d)} b`);
    expect(showText(quotes)).toBe('a\\u{201d} b');
    expect(one(scvString('memo'))).toEqual({ type: 'String', value: { kind: 'text', text: 'memo', quoted: true } });
    expect(one(scvSymbol('memo'))).toEqual({ type: 'Symbol', value: { kind: 'text', text: 'memo' } });
  });

  it('spells out what could hide or reorder text', () => {
    const cp = (...codes: number[]) => new TextEncoder().encode(String.fromCodePoint(...codes));
    // Right-to-left override, zero-width space, line separator, BOM, a control character, a soft hyphen.
    expect(showText(cp(0x61, 0x202e, 0x62))).toBe('a\\u{202e}b');
    expect(showText(cp(0x200b))).toBe('\\u{200b}');
    expect(showText(cp(0x2028))).toBe('\\u{2028}');
    expect(showText(cp(0xfeff, 0x61))).toBe('\\u{feff}a');
    expect(showText(cp(0x7, 0xad))).toBe('\\u{7}\\u{ad}');
    expect(showText(cp(0x4e2d, 0x6587))).toBe(String.fromCodePoint(0x4e2d, 0x6587));
  });

  it('gives bytes that are not UTF-8 back as bytes', () => {
    expect(showText(new Uint8Array([0xff, 0xfe]))).toBeNull();
    expect(one({ type: 'string', value: new Uint8Array([0xc3]) })).toMatchObject({ type: 'String', value: { kind: 'bytes', length: 1 } });
  });
});
