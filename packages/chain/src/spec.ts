/**
 * A contract's interface description (SEP-48), as far as the wallet reads
 * it: each function's inputs, their names, and which values each may be.
 * It comes from the `contractspecv0` custom section of the contract's Wasm,
 * read from the ledger: instance, then code. A Stellar Asset Contract has no
 * Wasm, so no description here.
 *
 * The description is the contract's own word, and may be wrong or hostile:
 * it only ever names arguments, never decides what they are. Only an input's
 * outer type is read (what a Vec or a Map holds is not), and nothing else:
 * no docs, no outputs, no events.
 */
import { type ScVal, equalBytes } from '@manatee/core';
import { hash, xdr } from '@stellar/stellar-sdk/base';
import type { ChainConfig } from './config.ts';
import { contractInstanceFromEntry, contractInstanceLedgerKey, entryFor } from './read.ts';

/** The ScVal types an input's value may be: `any` for `Val`; none for a type the wallet does not read. */
export type Accepts = 'any' | readonly ScVal['type'][];

export interface FunctionInput {
  readonly name: string;
  readonly accepts: Accepts;
}

/** A contract's functions by name, each with its inputs in order. A function the description gives twice is left out. */
export type ContractFunctions = ReadonlyMap<string, readonly FunctionInput[]>;

/** `SCSpecType` → the ScVal type it encodes to, for the types that are one. */
const PLAIN: Readonly<Record<number, ScVal['type']>> = {
  1: 'bool',
  2: 'void',
  3: 'error',
  4: 'u32',
  5: 'i32',
  6: 'u64',
  7: 'i64',
  8: 'timepoint',
  9: 'duration',
  10: 'u128',
  11: 'i128',
  12: 'u256',
  13: 'i256',
  14: 'bytes',
  16: 'string',
  17: 'symbol',
  19: 'address',
  // MuxedAddress
  20: 'address',
  1002: 'vec',
  1004: 'map',
  // Tuple, BytesN
  1005: 'vec',
  1006: 'bytes',
};

type TypeWire = xdr.ScSpecTypeDefWire;
type EntryWire = xdr.ScSpecEntryWire;

/** What a user-defined type encodes to: a struct a Map (named fields) or a Vec (a tuple struct), a union a Vec, an enum a u32, an error enum an Error. */
function udtAccepts(entry: EntryWire): ScVal['type'][] {
  switch (entry.kind) {
    case 1:
      return ['map', 'vec'];
    case 2:
      return ['vec'];
    case 3:
      return ['u32'];
    case 4:
      return ['error'];
    default:
      return [];
  }
}

function udtName(entry: EntryWire): string | null {
  switch (entry.kind) {
    case 1:
      return entry.udtStructV0.name.toString();
    case 2:
      return entry.udtUnionV0.name.toString();
    case 3:
      return entry.udtEnumV0.name.toString();
    case 4:
      return entry.udtErrorEnumV0.name.toString();
    default:
      return null;
  }
}

function accepts(type: TypeWire, udts: ReadonlyMap<string, ScVal['type'][]>): Accepts {
  const out: ScVal['type'][] = [];
  let t = type;
  // An Option may also be void.
  while (t.type === 1000) {
    out.push('void');
    t = t.option.valueType;
  }
  if (t.type === 0) return 'any';
  const plain = PLAIN[t.type];
  if (plain) out.push(plain);
  else if (t.type === 2000) out.push(...(udts.get(t.udt.name.toString()) ?? []));
  return [...new Set(out)];
}

/** WebAssembly's magic number and version 1. */
const WASM_HEADER = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

/** The custom section named `name`; null when there is none, or more than one. Throws for bytes that do not read as Wasm sections. */
function customSection(wasm: Uint8Array, name: string): Uint8Array | null {
  if (wasm.length < WASM_HEADER.length || !equalBytes(wasm.subarray(0, WASM_HEADER.length), WASM_HEADER)) throw new Error('not Wasm');
  let at = WASM_HEADER.length;
  const u32 = (): number => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = wasm[at++];
      if (byte === undefined) throw new Error('Wasm ends early');
      value += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return value;
    }
    throw new Error('Wasm number too long');
  };
  const want = new TextEncoder().encode(name);
  let found: Uint8Array | null = null;
  let count = 0;
  while (at < wasm.length) {
    const id = wasm[at++];
    const size = u32();
    const end = at + size;
    if (end > wasm.length) throw new Error('Wasm section ends past the code');
    if (id === 0) {
      const length = u32();
      if (at + length > end) throw new Error('Wasm section name ends past its section');
      if (equalBytes(wasm.subarray(at, at + length), want)) {
        found = wasm.subarray(at + length, end);
        count += 1;
      }
    }
    at = end;
  }
  return count === 1 ? found : null;
}

/**
 * The functions a contract's Wasm describes in its `contractspecv0` section.
 * Null for no description, or one that does not read: never throws.
 */
export function contractFunctionsFromWasm(wasm: Uint8Array): ContractFunctions | null {
  try {
    const section = customSection(wasm, 'contractspecv0');
    if (section === null) return null;
    const entries = xdr.decodeStream(xdr.ScSpecEntry, section).map((e) => e.toXdrObject());
    const udts = new Map<string, ScVal['type'][]>();
    for (const e of entries) {
      const name = udtName(e);
      if (name !== null) udts.set(name, [...(udts.get(name) ?? []), ...udtAccepts(e)]);
    }
    const functions = new Map<string, readonly FunctionInput[]>();
    const twice = new Set<string>();
    for (const e of entries) {
      if (e.kind !== 0) continue;
      const name = e.functionV0.name.toString();
      if (functions.has(name)) twice.add(name);
      functions.set(
        name,
        e.functionV0.inputs.map((i) => ({ name: i.name.toString(), accepts: accepts(i.type, udts) })),
      );
    }
    for (const name of twice) functions.delete(name);
    return functions;
  } catch {
    return null;
  }
}

/** The base64 `LedgerKey` of contract code by its hash. */
export function contractCodeLedgerKey(wasmHash: Uint8Array): string {
  return xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash })).toXDR('base64');
}

/**
 * A contract's functions as its Wasm describes them, read from the ledger in
 * two `getLedgerEntries` requests (its instance, then its code; the code must
 * hash to what the instance names). `stellar-asset` for a Stellar Asset
 * Contract, whose interface is built in. Null for anything else: no instance,
 * no code, no description, one that does not read.
 * Throws `NetworkError` or `RpcError` when the network cannot be read.
 */
export async function readContractFunctions(cfg: ChainConfig, contract: string): Promise<ContractFunctions | 'stellar-asset' | null> {
  let instanceKey: string;
  try {
    instanceKey = contractInstanceLedgerKey(contract);
  } catch {
    return null;
  }
  const instance = entryFor((await cfg.rpc.getLedgerEntries([instanceKey])).entries ?? [], instanceKey);
  if (instance === null) return null;
  let wasmHash: Uint8Array;
  try {
    const executable = contractInstanceFromEntry(instance.xdr, contract).executable;
    if (executable.type === 'stellarAsset') return 'stellar-asset';
    if (executable.type !== 'wasm') return null;
    wasmHash = executable.hash;
  } catch {
    return null;
  }
  const codeKey = contractCodeLedgerKey(wasmHash);
  const code = entryFor((await cfg.rpc.getLedgerEntries([codeKey])).entries ?? [], codeKey);
  if (code === null) return null;
  try {
    const data = xdr.LedgerEntryData.fromXDR(code.xdr, 'base64').toXdrObject();
    if (data.type !== 7 || !equalBytes(hash(data.contractCode.code), wasmHash)) return null;
    return contractFunctionsFromWasm(data.contractCode.code);
  } catch {
    return null;
  }
}
