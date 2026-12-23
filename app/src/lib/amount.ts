// XLM amounts as integers of stroops (1 XLM = 10,000,000 stroops). Never
// floating point: parsing, arithmetic and formatting all work on bigint.

export type Stroops = bigint;

export const DECIMALS = 7;
export const STROOPS_PER_XLM = 10_000_000n;
/** The largest amount a Stellar operation can carry (int64). */
export const MAX_STROOPS = 9_223_372_036_854_775_807n;

export function xlm(whole: number | bigint, stroops: number | bigint = 0n): Stroops {
  return BigInt(whole) * STROOPS_PER_XLM + BigInt(stroops);
}

export type AmountParse =
  | { ok: true; stroops: Stroops }
  | { ok: false; reason: 'empty' | 'not-a-number' | 'comma' | 'too-many-decimals' | 'zero' | 'too-large' };

/**
 * Reads what a person typed: "25", "25.5", "1,284.50", " .5 ". A dot is the
 * decimal point. Commas are allowed only as correct thousands groups; any
 * other comma is refused ('comma'), never dropped: on a keyboard whose
 * decimal key is a comma, "1,5" means 1.5 and must not become 15.
 * No signs, no exponents.
 */
export function parseXlm(input: string): AmountParse {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, reason: 'empty' };
  if (trimmed.includes(',') && !/^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(trimmed)) return { ok: false, reason: 'comma' };
  const text = trimmed.replace(/,/g, '');
  const match = /^(\d*)(?:\.(\d*))?$/.exec(text);
  if (!match || text === '.') return { ok: false, reason: 'not-a-number' };
  const whole = match[1] ?? '';
  const fraction = match[2] ?? '';
  if (fraction.length > DECIMALS) return { ok: false, reason: 'too-many-decimals' };
  const digits = (whole || '0') + fraction.padEnd(DECIMALS, '0');
  // Guard before BigInt so a pasted wall of digits cannot cost anything.
  if (digits.replace(/^0+/, '').length > 19) return { ok: false, reason: 'too-large' };
  const stroops = BigInt(digits);
  if (stroops > MAX_STROOPS) return { ok: false, reason: 'too-large' };
  if (stroops === 0n) return { ok: false, reason: 'zero' };
  return { ok: true, stroops };
}

export interface FormatOptions {
  /** Decimals always shown (default 2, as in "40.00"). */
  minDecimals?: number;
  /** Decimals shown at most (default 7: nothing is ever rounded away). */
  maxDecimals?: number;
  /** Thousands separator; empty for none. */
  group?: string;
  decimal?: string;
}

/** 12_845_000_000n → "1,284.50". Rounds toward zero past maxDecimals. */
export function formatXlm(stroops: Stroops, options: FormatOptions = {}): string {
  return formatUnits(stroops, DECIMALS, options);
}

/** The same for a token of any number of decimals: (1_500n, 3) → "1.50", (12n, 0) → "12". */
export function formatUnits(units: bigint, decimals: number, options: FormatOptions = {}): string {
  const { minDecimals = 2, maxDecimals = decimals, group = ',', decimal = '.' } = options;
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const digits = abs.toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  let fraction = digits.slice(digits.length - decimals).slice(0, maxDecimals);
  while (fraction.length > minDecimals && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
  const grouped = group ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, group) : whole;
  return (negative ? '-' : '') + grouped + (fraction ? decimal + fraction : '');
}

/** A fee as it is shown: to the next hundredth of an XLM, so never less than it is. */
export function feeToShow(fee: Stroops): Stroops {
  const hundredth = 100_000n;
  return ((fee + hundredth - 1n) / hundredth) * hundredth;
}

/** Digits a quote shows, a zero before the point included. */
const QUOTE_DIGITS = 6;

/**
 * An estimate: 574_313_084n → "57.4313", 1_148_626n → "0.11486". At most six
 * digits and at least two decimals, cut and never rounded up: a quote is not
 * shown better than it is.
 */
export function formatQuote(units: bigint, options: Pick<FormatOptions, 'group' | 'decimal'> = {}, decimals: number = DECIMALS): string {
  // Digits before the point: none under 1, fewer than none for each zero after it.
  const whole = units.toString().length - decimals;
  return formatUnits(units, decimals, { ...options, maxDecimals: whole > 0 ? Math.max(2, QUOTE_DIGITS - whole) : QUOTE_DIGITS - 1 - whole });
}

/** An amount as it is put into a field, for parseXlm to read back in any language: "1284.50". */
export function toInputValue(stroops: Stroops): string {
  return formatXlm(stroops, { group: '' });
}

export function minStroops(a: Stroops, b: Stroops): Stroops {
  return a < b ? a : b;
}

export function maxStroops(a: Stroops, b: Stroops): Stroops {
  return a > b ? a : b;
}
