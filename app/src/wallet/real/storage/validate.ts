// Small type guards for reading records back. Each record's guard lists every
// field of its type, so a field added to a record without a check here does
// not compile.

export type Check<T> = (value: unknown) => value is T;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const string: Check<string> = (v): v is string => typeof v === 'string';
export const number: Check<number> = (v): v is number => typeof v === 'number' && Number.isFinite(v);
export const hex = (length?: number): Check<string> => (v): v is string => typeof v === 'string' && /^([0-9a-f]{2})*$/.test(v) && (length === undefined || v.length === length * 2);
export const base64: Check<string> = (v): v is string => typeof v === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(v) && v.length % 4 === 0;
export const base64url: Check<string> = (v): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]+$/.test(v);

export function literal<const T extends string>(...values: T[]): Check<T> {
  return (v): v is T => typeof v === 'string' && (values as string[]).includes(v);
}

export function nullable<T>(check: Check<T>): Check<T | null> {
  return (v): v is T | null => v === null || check(v);
}

/** A field that may be missing: in records from before it was added, or where it does not apply. */
export function optional<T>(check: Check<T>): Check<T | undefined> {
  return (v): v is T | undefined => v === undefined || check(v);
}

export function arrayOf<T>(check: Check<T>): Check<T[]> {
  return (v): v is T[] => Array.isArray(v) && v.every(check);
}

/** An object with exactly these fields (extra fields are allowed and ignored by readers). */
export function shape<T>(fields: { [K in keyof T]-?: Check<T[K]> }): Check<T> {
  return (v): v is T => isRecord(v) && Object.entries(fields).every(([key, check]) => (check as Check<unknown>)(v[key]));
}

export function oneOf<T>(...checks: Check<T>[]): Check<T> {
  return (v): v is T => checks.some((check) => check(v));
}
