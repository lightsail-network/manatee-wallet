/** Strict readers for contract values: anything unexpected is an error. */
import { ManateeError } from '../errors.ts';
import type { ScAddress, ScVal } from './scval.ts';

const fail = (what: string, message: string): never => {
  throw new ManateeError('invalid-value', `${what}: ${message}`);
};

export function expectType<T extends ScVal['type']>(
  v: ScVal,
  type: T,
  what: string,
): Extract<ScVal, { type: T }> {
  if (v.type !== type) fail(what, `expected ${type}, got ${v.type}`);
  return v as Extract<ScVal, { type: T }>;
}

export function expectU32(v: ScVal, what: string): number {
  return expectType(v, 'u32', what).value;
}

export function expectBytes(v: ScVal, what: string, length?: number): Uint8Array {
  const value = expectType(v, 'bytes', what).value;
  if (length !== undefined && value.length !== length)
    fail(what, `expected ${length} bytes, got ${value.length}`);
  return value;
}

export function expectStringBytes(v: ScVal, what: string): Uint8Array {
  return expectType(v, 'string', what).value;
}

export function expectSymbol(v: ScVal, what: string): string {
  return expectType(v, 'symbol', what).value;
}

export function expectAddress(v: ScVal, what: string): ScAddress {
  return expectType(v, 'address', what).value;
}

export function expectVec(v: ScVal, what: string): readonly ScVal[] {
  const value = expectType(v, 'vec', what).value;
  return value ?? fail(what, 'absent vec');
}

export function expectOption<T>(v: ScVal, what: string, read: (v: ScVal, what: string) => T): T | null {
  return v.type === 'void' ? null : read(v, what);
}

/** A contract struct: a map whose keys are exactly `fields` (as symbols). */
export function expectStruct<K extends string>(
  v: ScVal,
  fields: readonly K[],
  what: string,
): Record<K, ScVal> {
  const entries = expectType(v, 'map', what).value ?? fail(what, 'absent map');
  const out = Object.create(null) as Partial<Record<K, ScVal>>;
  for (const { key, val } of entries) {
    const name = expectSymbol(key, `${what} field name`) as K;
    if (!fields.includes(name)) fail(what, `unexpected field ${name}`);
    if (out[name] !== undefined) fail(what, `duplicate field ${name}`);
    out[name] = val;
  }
  for (const f of fields) if (out[f] === undefined) fail(what, `missing field ${f}`);
  return out as Record<K, ScVal>;
}

/** A contract enum value: `[Symbol(variant), ...fields]`. */
export function expectEnum(v: ScVal, what: string): { variant: string; fields: readonly ScVal[] } {
  const items = expectVec(v, what);
  const [head, ...fields] = items;
  if (head === undefined) fail(what, 'empty enum vec');
  return { variant: expectSymbol(head as ScVal, `${what} variant`), fields };
}

export function expectArity(fields: readonly ScVal[], n: number, what: string): void {
  if (fields.length !== n) fail(what, `expected ${n} fields, got ${fields.length}`);
}
