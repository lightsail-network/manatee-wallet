/**
 * Soroban contract values (`SCVal`) and addresses (`SCAddress`): a plain
 * TypeScript model, its XDR encoding and decoding, and the total order the
 * host uses for map keys.
 *
 * The model is lossless: decoding then encoding gives back the same bytes.
 * Strings are kept as bytes, since a Soroban `String` need not be UTF-8.
 */
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { ManateeError } from '../errors.ts';
import {
  STRKEY_VERSION,
  decodeAddress,
  decodeMuxedAccountAddress,
  decodeMuxedContractAddress,
  encodeMuxedAccountAddress,
  encodeMuxedContractAddress,
  encodeStrKey,
} from '../strkey.ts';
import { XdrError, type XdrReader, type XdrWriter, decodeXdr, encodeXdr } from './codec.ts';

// ------------------------------------------------------------------ model

export type ScAddress =
  | { readonly type: 'account'; readonly publicKey: Uint8Array }
  | { readonly type: 'contract'; readonly contractId: Uint8Array }
  | { readonly type: 'muxedAccount'; readonly id: bigint; readonly publicKey: Uint8Array }
  /** Claimable balance id, version 0 (a 32-byte hash). */
  | { readonly type: 'claimableBalance'; readonly balanceId: Uint8Array }
  | { readonly type: 'liquidityPool'; readonly poolId: Uint8Array }
  | { readonly type: 'muxedContract'; readonly id: bigint; readonly contractId: Uint8Array };

export type ContractExecutable =
  | { readonly type: 'wasm'; readonly hash: Uint8Array }
  | { readonly type: 'stellarAsset' }
  /** `CONTRACT_EXECUTABLE_EXTERNAL_REF` (2): code another contract keeps under a tag. */
  | { readonly type: 'externalRef'; readonly owner: ScAddress; readonly tag: Uint8Array };

export interface ScMapEntry {
  readonly key: ScVal;
  readonly val: ScVal;
}

export type ScVal =
  | { readonly type: 'bool'; readonly value: boolean }
  | { readonly type: 'void' }
  /** `errorType` is `SCErrorType` (0 = contract); `code` is the contract code or `SCErrorCode`. */
  | { readonly type: 'error'; readonly errorType: number; readonly code: number }
  | { readonly type: 'u32'; readonly value: number }
  | { readonly type: 'i32'; readonly value: number }
  | { readonly type: 'u64'; readonly value: bigint }
  | { readonly type: 'i64'; readonly value: bigint }
  | { readonly type: 'timepoint'; readonly value: bigint }
  | { readonly type: 'duration'; readonly value: bigint }
  | { readonly type: 'u128'; readonly value: bigint }
  | { readonly type: 'i128'; readonly value: bigint }
  | { readonly type: 'u256'; readonly value: bigint }
  | { readonly type: 'i256'; readonly value: bigint }
  | { readonly type: 'bytes'; readonly value: Uint8Array }
  | { readonly type: 'string'; readonly value: Uint8Array }
  | { readonly type: 'symbol'; readonly value: string }
  /** `null` is the absent `SCVec*`, which the host never produces. */
  | { readonly type: 'vec'; readonly value: readonly ScVal[] | null }
  | { readonly type: 'map'; readonly value: readonly ScMapEntry[] | null }
  | { readonly type: 'address'; readonly value: ScAddress }
  | {
      readonly type: 'contractInstance';
      readonly executable: ContractExecutable;
      readonly storage: readonly ScMapEntry[] | null;
    }
  | { readonly type: 'ledgerKeyContractInstance' }
  | { readonly type: 'ledgerKeyNonce'; readonly nonce: bigint }
  /** `SCV_EXECUTABLE_TAG` (22): an `SCString`. */
  | { readonly type: 'executableTag'; readonly value: Uint8Array };

export type ScValType = ScVal['type'];

/** `SCValType` discriminants, in XDR order. */
const SCV_TYPES: readonly ScValType[] = [
  'bool',
  'void',
  'error',
  'u32',
  'i32',
  'u64',
  'i64',
  'timepoint',
  'duration',
  'u128',
  'i128',
  'u256',
  'i256',
  'bytes',
  'string',
  'symbol',
  'vec',
  'map',
  'address',
  'contractInstance',
  'ledgerKeyContractInstance',
  'ledgerKeyNonce',
  'executableTag',
];
const SCV_INDEX = new Map(SCV_TYPES.map((t, i) => [t, i]));
/** `SCAddressType` discriminants, in XDR order. */
const ADDRESS_TYPES = [
  'account',
  'contract',
  'muxedAccount',
  'claimableBalance',
  'liquidityPool',
  'muxedContract',
] as const;

const SCSYMBOL_MAX = 32;
const SYMBOL_RE = /^[A-Za-z0-9_]{0,32}$/;
const SCE_CONTRACT = 0;
const SCE_TYPE_MAX = 9;
const SCE_CODE_MAX = 9;

// ------------------------------------------------------------------ constructors

export const scvVoid: ScVal = { type: 'void' };
export const scvBool = (value: boolean): ScVal => ({ type: 'bool', value });
export const scvU32 = (value: number): ScVal => {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new RangeError('u32 out of range');
  return { type: 'u32', value };
};
export const scvI128 = (value: bigint): ScVal => ({ type: 'i128', value });
export const scvBytes = (value: Uint8Array): ScVal => ({ type: 'bytes', value: value.slice() });
/** A `String` holding the UTF-8 bytes of `text`. */
export const scvString = (text: string): ScVal => ({ type: 'string', value: utf8ToBytes(text) });
export const scvSymbol = (value: string): ScVal => {
  if (!SYMBOL_RE.test(value))
    throw new ManateeError('invalid-value', `invalid symbol ${JSON.stringify(value)}`);
  return { type: 'symbol', value };
};
export const scvVec = (items: readonly ScVal[]): ScVal => ({ type: 'vec', value: [...items] });
/** An address from a `G…` or `C…` strkey, or an `ScAddress`. */
export const scvAddress = (address: string | ScAddress): ScVal => ({
  type: 'address',
  value: typeof address === 'string' ? scAddressFromStrKey(address) : address,
});
/** `Option<T>`: the value, or void for `null`. */
export const scvOption = (value: ScVal | null): ScVal => value ?? scvVoid;

/** A map with its entries sorted as the host requires. Duplicate keys are an error. */
export function scvMap(entries: readonly ScMapEntry[]): ScVal {
  return { type: 'map', value: sortMapEntries(entries) };
}

/** A contract struct: an `SCMap` keyed by field name symbols. */
export function scvStruct(fields: Readonly<Record<string, ScVal>>): ScVal {
  return scvMap(Object.entries(fields).map(([k, val]) => ({ key: scvSymbol(k), val })));
}

/** A contract enum value: `[Symbol(variant), ...fields]`. */
export function scvEnum(variant: string, ...fields: readonly ScVal[]): ScVal {
  return scvVec([scvSymbol(variant), ...fields]);
}

/** An `ScAddress` from a `G…`, `C…`, `M…` or `W…` strkey. */
export function scAddressFromStrKey(address: string): ScAddress {
  if (typeof address === 'string' && address.startsWith('M')) {
    const m = decodeMuxedAccountAddress(address);
    return { type: 'muxedAccount', id: m.id, publicKey: m.publicKey };
  }
  if (typeof address === 'string' && address.startsWith('W')) {
    const w = decodeMuxedContractAddress(address);
    return { type: 'muxedContract', id: w.id, contractId: w.contractId };
  }
  const decoded = decodeAddress(address);
  return decoded.type === 'account'
    ? { type: 'account', publicKey: decoded.publicKey }
    : { type: 'contract', contractId: decoded.contractId };
}

/** The strkey of any `ScAddress` (`G`, `C`, `M`, `B`, `L` or `W`). */
export function scAddressToStrKey(address: ScAddress): string {
  const bytes =
    address.type === 'account' || address.type === 'muxedAccount'
      ? address.publicKey
      : address.type === 'contract' || address.type === 'muxedContract'
        ? address.contractId
        : address.type === 'claimableBalance'
          ? address.balanceId
          : address.poolId;
  if (bytes.length !== 32) throw new XdrError('an address must hold 32 bytes');
  switch (address.type) {
    case 'account':
      return encodeStrKey(STRKEY_VERSION.account, address.publicKey);
    case 'contract':
      return encodeStrKey(STRKEY_VERSION.contract, address.contractId);
    case 'muxedAccount':
      return encodeMuxedAccountAddress(address.publicKey, address.id);
    case 'claimableBalance':
      return encodeStrKey(STRKEY_VERSION.claimableBalance, new Uint8Array([0, ...address.balanceId]));
    case 'liquidityPool':
      return encodeStrKey(STRKEY_VERSION.liquidityPool, address.poolId);
    case 'muxedContract':
      return encodeMuxedContractAddress(address.contractId, address.id);
  }
}

// ------------------------------------------------------------------ order

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

function compareNum(a: number | bigint, b: number | bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareSeq<T>(a: readonly T[] | null, b: readonly T[] | null, cmp: (x: T, y: T) => number): number {
  // Option: None sorts before Some. Sequences: element by element, then by length.
  if (a === null || b === null) return a === b ? 0 : a === null ? -1 : 1;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = cmp(a[i] as T, b[i] as T);
    if (d !== 0) return d;
  }
  return compareNum(a.length, b.length);
}

export function compareScAddress(a: ScAddress, b: ScAddress): number {
  const d = compareNum(ADDRESS_TYPES.indexOf(a.type), ADDRESS_TYPES.indexOf(b.type));
  if (d !== 0) return d;
  switch (a.type) {
    case 'account':
      return compareBytes(a.publicKey, (b as typeof a).publicKey);
    case 'contract':
      return compareBytes(a.contractId, (b as typeof a).contractId);
    case 'muxedAccount': {
      const o = b as typeof a;
      return compareNum(a.id, o.id) || compareBytes(a.publicKey, o.publicKey);
    }
    case 'claimableBalance':
      return compareBytes(a.balanceId, (b as typeof a).balanceId);
    case 'liquidityPool':
      return compareBytes(a.poolId, (b as typeof a).poolId);
    case 'muxedContract': {
      const o = b as typeof a;
      return compareNum(a.id, o.id) || compareBytes(a.contractId, o.contractId);
    }
  }
}

const compareEntry = (x: ScMapEntry, y: ScMapEntry): number =>
  compareScVal(x.key, y.key) || compareScVal(x.val, y.val);

/**
 * The host's total order on values (soroban-env-host `Compare`, the same as
 * the derived order of the XDR types): first by `SCValType`, then by content.
 * Bytes, strings and symbols compare byte by byte, then by length; vectors
 * and maps element by element, then by length.
 */
export function compareScVal(a: ScVal, b: ScVal): number {
  const d = compareNum(SCV_INDEX.get(a.type) ?? -1, SCV_INDEX.get(b.type) ?? -1);
  if (d !== 0) return d;
  switch (a.type) {
    case 'void':
    case 'ledgerKeyContractInstance':
      return 0;
    case 'bool':
      return compareNum(Number(a.value), Number((b as typeof a).value));
    case 'error': {
      const o = b as typeof a;
      return compareNum(a.errorType, o.errorType) || compareNum(a.code, o.code);
    }
    case 'u32':
    case 'i32':
      return compareNum(a.value, (b as typeof a).value);
    case 'u64':
    case 'i64':
    case 'timepoint':
    case 'duration':
    case 'u128':
    case 'i128':
    case 'u256':
    case 'i256':
      return compareNum(a.value, (b as typeof a).value);
    case 'bytes':
    case 'string':
      return compareBytes(a.value, (b as typeof a).value);
    case 'symbol': {
      const o = (b as typeof a).value;
      return a.value < o ? -1 : a.value > o ? 1 : 0;
    }
    case 'vec':
      return compareSeq(a.value, (b as typeof a).value, compareScVal);
    case 'map':
      return compareSeq(a.value, (b as typeof a).value, compareEntry);
    case 'address':
      return compareScAddress(a.value, (b as typeof a).value);
    case 'ledgerKeyNonce':
      return compareNum(a.nonce, (b as typeof a).nonce);
    case 'executableTag':
      return compareBytes(a.value, (b as typeof a).value);
    case 'contractInstance':
      throw new ManateeError('invalid-value', 'contract instances are not compared');
  }
}

/** Sorts map entries by key; throws on a duplicate key. */
export function sortMapEntries(entries: readonly ScMapEntry[]): ScMapEntry[] {
  const sorted = [...entries].sort((x, y) => compareScVal(x.key, y.key));
  for (let i = 1; i < sorted.length; i++) {
    if (compareScVal((sorted[i - 1] as ScMapEntry).key, (sorted[i] as ScMapEntry).key) === 0) {
      throw new ManateeError('invalid-value', 'duplicate map key');
    }
  }
  return sorted;
}

// ------------------------------------------------------------------ XDR

const MASK64 = (1n << 64n) - 1n;

function writeU128(w: XdrWriter, v: bigint): void {
  if (v < 0n || v >> 128n !== 0n) throw new XdrError('u128 out of range');
  w.u64(v >> 64n).u64(v & MASK64);
}
function writeI128(w: XdrWriter, v: bigint): void {
  if (v < -(1n << 127n) || v >= 1n << 127n) throw new XdrError('i128 out of range');
  w.i64(v >> 64n).u64(v & MASK64);
}
function writeU256(w: XdrWriter, v: bigint): void {
  if (v < 0n || v >> 256n !== 0n) throw new XdrError('u256 out of range');
  w.u64((v >> 192n) & MASK64)
    .u64((v >> 128n) & MASK64)
    .u64((v >> 64n) & MASK64)
    .u64(v & MASK64);
}
function writeI256(w: XdrWriter, v: bigint): void {
  if (v < -(1n << 255n) || v >= 1n << 255n) throw new XdrError('i256 out of range');
  w.i64(v >> 192n)
    .u64((v >> 128n) & MASK64)
    .u64((v >> 64n) & MASK64)
    .u64(v & MASK64);
}

export function writeScAddress(w: XdrWriter, a: ScAddress): void {
  w.u32(ADDRESS_TYPES.indexOf(a.type));
  switch (a.type) {
    case 'account':
      w.u32(0).fixed(a.publicKey, 32); // PUBLIC_KEY_TYPE_ED25519
      return;
    case 'contract':
      w.fixed(a.contractId, 32);
      return;
    case 'muxedAccount':
      w.u64(a.id).fixed(a.publicKey, 32);
      return;
    case 'claimableBalance':
      w.u32(0).fixed(a.balanceId, 32); // CLAIMABLE_BALANCE_ID_TYPE_V0
      return;
    case 'liquidityPool':
      w.fixed(a.poolId, 32);
      return;
    case 'muxedContract':
      w.u64(a.id).fixed(a.contractId, 32); // MuxedContract { uint64 id; ContractID contractId; }
      return;
  }
}

export function readScAddress(r: XdrReader): ScAddress {
  const t = r.u32();
  switch (t) {
    case 0: {
      const keyType = r.u32();
      if (keyType !== 0) throw new XdrError(`unknown public key type ${keyType}`);
      return { type: 'account', publicKey: r.fixed(32) };
    }
    case 1:
      return { type: 'contract', contractId: r.fixed(32) };
    case 2: {
      const id = r.u64();
      return { type: 'muxedAccount', id, publicKey: r.fixed(32) };
    }
    case 3: {
      const v = r.u32();
      if (v !== 0) throw new XdrError(`unknown claimable balance id type ${v}`);
      return { type: 'claimableBalance', balanceId: r.fixed(32) };
    }
    case 4:
      return { type: 'liquidityPool', poolId: r.fixed(32) };
    case 5: {
      const id = r.u64();
      return { type: 'muxedContract', id, contractId: r.fixed(32) };
    }
    default:
      throw new XdrError(`unknown SCAddress type ${t}`);
  }
}

export function writeContractExecutable(w: XdrWriter, e: ContractExecutable): void {
  if (e.type === 'wasm') w.u32(0).fixed(e.hash, 32);
  else if (e.type === 'stellarAsset') w.u32(1);
  else {
    w.u32(2);
    writeScAddress(w, e.owner);
    w.var(e.tag);
  }
}

export function readContractExecutable(r: XdrReader): ContractExecutable {
  const t = r.u32();
  if (t === 0) return { type: 'wasm', hash: r.fixed(32) };
  if (t === 1) return { type: 'stellarAsset' };
  if (t === 2) {
    const owner = readScAddress(r);
    return { type: 'externalRef', owner, tag: r.var() };
  }
  throw new XdrError(`unknown contract executable type ${t}`);
}

function writeMap(w: XdrWriter, entries: readonly ScMapEntry[] | null): void {
  if (entries === null) {
    w.u32(0);
    return;
  }
  w.u32(1).u32(entries.length);
  for (const { key, val } of entries) {
    writeScVal(w, key);
    writeScVal(w, val);
  }
}

function readMap(r: XdrReader, depth: number): ScMapEntry[] | null {
  if (!r.optional()) return null;
  const n = r.arrayLength();
  const out: ScMapEntry[] = [];
  for (let i = 0; i < n; i++) out.push({ key: readScVal(r, depth + 1), val: readScVal(r, depth + 1) });
  return out;
}

export function writeScVal(w: XdrWriter, v: ScVal): void {
  const index = SCV_INDEX.get(v.type);
  if (index === undefined) throw new XdrError(`unknown SCVal type ${String((v as { type: unknown }).type)}`);
  w.u32(index);
  switch (v.type) {
    case 'bool':
      w.bool(v.value);
      return;
    case 'void':
    case 'ledgerKeyContractInstance':
      return;
    case 'error':
      if (!Number.isInteger(v.errorType) || v.errorType < 0 || v.errorType > SCE_TYPE_MAX) {
        throw new XdrError('unknown SCError type');
      }
      w.u32(v.errorType);
      if (v.errorType !== SCE_CONTRACT && (v.code < 0 || v.code > SCE_CODE_MAX)) {
        throw new XdrError('unknown SCErrorCode');
      }
      w.u32(v.code);
      return;
    case 'u32':
      w.u32(v.value);
      return;
    case 'i32':
      w.i32(v.value);
      return;
    case 'u64':
    case 'timepoint':
    case 'duration':
      w.u64(v.value);
      return;
    case 'i64':
      w.i64(v.value);
      return;
    case 'u128':
      writeU128(w, v.value);
      return;
    case 'i128':
      writeI128(w, v.value);
      return;
    case 'u256':
      writeU256(w, v.value);
      return;
    case 'i256':
      writeI256(w, v.value);
      return;
    case 'bytes':
    case 'string':
      w.var(v.value);
      return;
    case 'symbol':
      if (!SYMBOL_RE.test(v.value)) throw new XdrError('invalid symbol');
      w.var(utf8ToBytes(v.value), SCSYMBOL_MAX);
      return;
    case 'vec':
      if (v.value === null) {
        w.u32(0);
        return;
      }
      w.u32(1).u32(v.value.length);
      for (const item of v.value) writeScVal(w, item);
      return;
    case 'map':
      writeMap(w, v.value);
      return;
    case 'address':
      writeScAddress(w, v.value);
      return;
    case 'contractInstance':
      writeContractExecutable(w, v.executable);
      writeMap(w, v.storage);
      return;
    case 'ledgerKeyNonce':
      w.i64(v.nonce);
      return;
    case 'executableTag':
      w.var(v.value);
      return;
  }
}

/** XDR nesting limit, the same as the host's default depth limit. */
const MAX_DEPTH = 500;

export function readScVal(r: XdrReader, depth = 0): ScVal {
  if (depth > MAX_DEPTH) throw new XdrError('SCVal nested too deeply');
  const index = r.u32();
  const type = SCV_TYPES[index];
  switch (type) {
    case 'bool':
      return { type, value: r.bool() };
    case 'void':
    case 'ledgerKeyContractInstance':
      return { type };
    case 'error': {
      const errorType = r.u32();
      if (errorType > SCE_TYPE_MAX) throw new XdrError(`unknown SCError type ${errorType}`);
      const code = r.u32();
      if (errorType !== SCE_CONTRACT && code > SCE_CODE_MAX)
        throw new XdrError(`unknown SCErrorCode ${code}`);
      return { type, errorType, code };
    }
    case 'u32':
      return { type, value: r.u32() };
    case 'i32':
      return { type, value: r.i32() };
    case 'u64':
    case 'timepoint':
    case 'duration':
      return { type, value: r.u64() };
    case 'i64':
      return { type, value: r.i64() };
    case 'u128': {
      const hi = r.u64();
      return { type, value: (hi << 64n) | r.u64() };
    }
    case 'i128': {
      const hi = r.i64();
      return { type, value: (hi << 64n) | r.u64() };
    }
    case 'u256':
    case 'i256': {
      const hiHi = type === 'u256' ? r.u64() : r.i64();
      const hiLo = r.u64();
      const loHi = r.u64();
      const loLo = r.u64();
      return { type, value: (hiHi << 192n) | (hiLo << 128n) | (loHi << 64n) | loLo };
    }
    case 'bytes':
    case 'string':
      return { type, value: r.var() };
    case 'symbol': {
      const raw = r.var(SCSYMBOL_MAX);
      const value = String.fromCharCode(...raw);
      if (!SYMBOL_RE.test(value)) throw new XdrError('invalid symbol');
      return { type, value };
    }
    case 'vec': {
      if (!r.optional()) return { type, value: null };
      const n = r.arrayLength();
      const items: ScVal[] = [];
      for (let i = 0; i < n; i++) items.push(readScVal(r, depth + 1));
      return { type, value: items };
    }
    case 'map':
      return { type, value: readMap(r, depth) };
    case 'address':
      return { type, value: readScAddress(r) };
    case 'contractInstance': {
      const executable = readContractExecutable(r);
      return { type, executable, storage: readMap(r, depth) };
    }
    case 'ledgerKeyNonce':
      return { type, nonce: r.i64() };
    case 'executableTag':
      return { type, value: r.var() };
    case undefined:
      break;
  }
  throw new XdrError(`unknown SCVal type ${index}`);
}

export function encodeScVal(v: ScVal): Uint8Array {
  return encodeXdr((w) => writeScVal(w, v));
}

export function decodeScVal(bytes: Uint8Array): ScVal {
  return decodeXdr(bytes, (r) => readScVal(r));
}
