// A contract call as the person sees it: the function, the full contract
// address, then the arguments in order, each with its type and its raw value.
// Nothing is decoded or named, except the wallet's own address. Text from a
// site is shown so that it cannot pass for something else: control, bidi and
// invisible characters are spelled out.

import { type AuthorizedInvocation, type ScVal, bytesToHex, scAddressToStrKey } from '@manatee/core';

export type ValueView =
  /** A number, symbol or boolean as it is; a string (`quoted`) to show in quotation marks. */
  | { readonly kind: 'text'; readonly text: string; readonly quoted?: true }
  | { readonly kind: 'address'; readonly address: string; readonly mine: boolean }
  /** Hex in groups of eight; a long string of bytes shows its first two rows and its last (`tail` set). */
  | { readonly kind: 'bytes'; readonly head: readonly string[]; readonly tail: readonly string[] | null; readonly length: number }
  | { readonly kind: 'list'; readonly items: readonly ArgView[] }
  /** `name`: the key to show in bold beside its value (a symbol, or a short string in quotes); null: show the key as a value of its own. */
  | { readonly kind: 'map'; readonly entries: readonly { readonly key: ArgView; readonly value: ArgView; readonly name: string | null }[] }
  | { readonly kind: 'none' };

export interface ArgView {
  /** The value's type as written in contracts: u32, i128, Address, Bytes, … */
  readonly type: string;
  readonly value: ValueView;
}

export interface CallView {
  readonly contract: string;
  readonly fn: string;
  readonly args: readonly ArgView[];
}

/** A call too deep or too large to show in full is not shown at all. */
export class TooLargeToShow extends Error {
  constructor() {
    super('the call is too large to show');
    this.name = 'TooLargeToShow';
  }
}

const MAX_DEPTH = 12;
const MAX_VALUES = 4000;
/** Above this many bytes, only the two ends are shown, and the length. */
const BYTES_IN_FULL = 48;

/** Each ScVal type's name, as written in contracts. */
export const TYPE: Record<ScVal['type'], string> = {
  bool: 'bool',
  void: 'Void',
  error: 'Error',
  u32: 'u32',
  i32: 'i32',
  u64: 'u64',
  i64: 'i64',
  timepoint: 'Timepoint',
  duration: 'Duration',
  u128: 'u128',
  i128: 'i128',
  u256: 'U256',
  i256: 'I256',
  bytes: 'Bytes',
  string: 'String',
  symbol: 'Symbol',
  vec: 'Vec',
  map: 'Map',
  address: 'Address',
  contractInstance: 'ContractInstance',
  ledgerKeyContractInstance: 'LedgerKeyContractInstance',
  ledgerKeyNonce: 'LedgerKeyNonce',
  executableTag: 'ExecutableTag',
};

const ERROR_TYPES = ['Contract', 'WasmVm', 'Context', 'Storage', 'Object', 'Crypto', 'Events', 'Budget', 'Value', 'Auth'];
const ERROR_CODES = ['ArithDomain', 'IndexBounds', 'InvalidInput', 'MissingValue', 'ExistingValue', 'ExceededLimit', 'InvalidAction', 'InternalError', 'UnexpectedType', 'UnexpectedSize'];

/** Characters that could make text read as something it is not: controls, bidi marks, invisible ones. */
const HIDDEN: readonly (readonly [number, number])[] = [
  [0x0, 0x1f], [0x7f, 0x9f], [0xad, 0xad], [0x61c, 0x61c], [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180e, 0x180e], [0x200b, 0x200f],
  [0x2028, 0x202e], [0x2060, 0x206f], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0xffa0, 0xffa0], [0xfff0, 0xfffb],
];
const isHidden = (cp: number) => HIDDEN.some(([from, to]) => cp >= from && cp <= to);

/** Quotation marks a string is shown in; inside a string they are spelled out, so it cannot seem to end early. */
const OPEN_QUOTE = 0x201c;
const CLOSE_QUOTE = 0x201d;
/** A map key shown beside its value: at most this many characters. */
const SHORT_KEY = 32;

/** A Soroban string as text (for quotation marks), with what could hide or mislead spelled out; null for bytes that are not UTF-8. */
export function showText(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  let escaped = '';
  for (const c of text) {
    const cp = c.codePointAt(0) ?? 0;
    escaped += c === '\\' ? '\\\\' : isHidden(cp) || cp === OPEN_QUOTE || cp === CLOSE_QUOTE ? `\\u{${cp.toString(16)}}` : c;
  }
  return escaped;
}

function hexGroups(bytes: Uint8Array): string[] {
  return bytesToHex(bytes).match(/.{1,8}/g) ?? [];
}

function bytesView(bytes: Uint8Array): ValueView {
  if (bytes.length <= BYTES_IN_FULL) return { kind: 'bytes', head: hexGroups(bytes), tail: null, length: bytes.length };
  // Four groups of eight to a row: the first two rows, then the last.
  return { kind: 'bytes', head: hexGroups(bytes.slice(0, 32)), tail: hexGroups(bytes.slice(-16)), length: bytes.length };
}

/** A map key to show in bold beside its value: a symbol as it is, a short string in quotation marks; null otherwise. */
function keyName(key: ScVal): string | null {
  if (key.type === 'symbol') return key.value;
  if (key.type !== 'string') return null;
  const text = showText(key.value);
  return text !== null && text.length <= SHORT_KEY ? `${String.fromCodePoint(OPEN_QUOTE)}${text}${String.fromCodePoint(CLOSE_QUOTE)}` : null;
}

class Describer {
  private count = 0;
  constructor(private readonly wallet: string) {}

  value(v: ScVal, depth: number): ArgView {
    this.count += 1;
    if (depth > MAX_DEPTH || this.count > MAX_VALUES) throw new TooLargeToShow();
    const type = TYPE[v.type];
    switch (v.type) {
      case 'bool':
        return { type, value: { kind: 'text', text: v.value ? 'true' : 'false' } };
      case 'void':
        return { type, value: { kind: 'none' } };
      case 'error': {
        const kind = ERROR_TYPES[v.errorType] ?? String(v.errorType);
        const code = v.errorType === 0 ? `#${v.code}` : (ERROR_CODES[v.code] ?? `#${v.code}`);
        return { type, value: { kind: 'text', text: `Error(${kind}, ${code})` } };
      }
      case 'u32':
      case 'i32':
      case 'u64':
      case 'i64':
      case 'timepoint':
      case 'duration':
      case 'u128':
      case 'i128':
      case 'u256':
      case 'i256':
        return { type, value: { kind: 'text', text: v.value.toString() } };
      case 'bytes':
        return { type, value: bytesView(v.value) };
      case 'string': {
        const text = showText(v.value);
        return { type, value: text === null ? bytesView(v.value) : { kind: 'text', text, quoted: true } };
      }
      case 'symbol':
        return { type, value: { kind: 'text', text: v.value } };
      case 'address': {
        const address = scAddressToStrKey(v.value);
        return { type, value: { kind: 'address', address, mine: address === this.wallet } };
      }
      case 'vec':
        return { type, value: { kind: 'list', items: (v.value ?? []).map((item) => this.value(item, depth + 1)) } };
      case 'map':
        return { type, value: { kind: 'map', entries: (v.value ?? []).map((e) => ({ key: this.value(e.key, depth + 1), value: this.value(e.val, depth + 1), name: keyName(e.key) })) } };
      default:
        return { type, value: { kind: 'none' } };
    }
  }
}

/** A call to show. Throws TooLargeToShow for arguments nested or numerous beyond what a person can check. */
export function describeCall(call: { readonly contract: string; readonly fn: string; readonly args: readonly ScVal[] }, wallet: string): CallView {
  const d = new Describer(wallet);
  return { contract: call.contract, fn: call.fn, args: call.args.map((a) => d.value(a, 0)) };
}

/** An invocation of an authorisation tree, as a call to show (contract functions only: anything else is refused before). */
export function describeInvocation(invocation: AuthorizedInvocation, wallet: string): CallView {
  const f = invocation.function;
  if (f.type !== 'contractFn') throw new Error('only contract functions are shown');
  return describeCall({ contract: scAddressToStrKey(f.contract), fn: f.functionName, args: f.args }, wallet);
}
