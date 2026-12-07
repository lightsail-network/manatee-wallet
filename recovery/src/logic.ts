/** The page's logic that does not touch the DOM or the network. */
import type { RecoveryCodeCheck } from '@manatee/core';

/** The most decimals a token may have here: an i128 holds 38 digits. More is refused, not computed. */
export const MAX_DECIMALS = 38;

/** The largest amount a token transfer carries (i128). */
const I128_MAX = 2n ** 127n - 1n;

/**
 * Parses a decimal amount with at most `decimals` places. The point is the
 * decimal separator; a comma only separates thousands, in groups of exactly
 * three (`1,000.5`). Anything else (`1,5` typed as one and a half) is not an
 * amount. Null when it is not one, not positive, or more than an i128 holds.
 */
export function parseAmount(text: string, decimals: number): bigint | null {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > MAX_DECIMALS) return null;
  // An i128 has 39 digits; with separators and decimals no amount is longer than this.
  if (text.length > 100) return null;
  const m = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d*))?$/.exec(text.trim());
  if (m === null) return null;
  const whole = (m[1] ?? '0').replace(/,/g, '');
  const frac = m[2] ?? '';
  if (frac.length > decimals) return null;
  const v = BigInt(whole) * 10n ** BigInt(decimals) + BigInt((frac + '0'.repeat(decimals)).slice(0, decimals) || '0');
  return v > 0n && v <= I128_MAX ? v : null;
}

/** An amount in the token's units, without trailing zeros. */
export function formatAmount(value: bigint, decimals: number): string {
  const neg = value < 0n;
  const v = neg ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = (v / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = decimals === 0 ? '' : (v % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}

/** `GABC…WXYZ`. */
export function shorten(address: string): string {
  return address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-6)}` : address;
}

export type WordsProblem =
  | { readonly kind: 'count'; readonly count: number }
  | { readonly kind: 'unknown'; readonly positions: readonly number[] }
  | { readonly kind: 'checksum' };

/** The first thing to tell the person about their words, or null when they are valid. */
export function wordsProblem(check: RecoveryCodeCheck): WordsProblem | null {
  if (check.valid) return null;
  if (check.problems.includes('unknown-words')) return { kind: 'unknown', positions: check.unknownWords.map((w) => w.position) };
  if (check.problems.includes('word-count')) return { kind: 'count', count: check.wordCount };
  return { kind: 'checksum' };
}

/** The next `manatee#NN` name after the names in use. */
export function nextPasskeyName(names: readonly string[]): string {
  let max = 0;
  for (const n of names) {
    const m = /^manatee#(\d{1,2})$/.exec(n);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `manatee#${String(Math.min(max + 1, 99)).padStart(2, '0')}`;
}

/** The person typed the new words back exactly (after normalisation). */
export function sameWords(shown: string, typed: string, normalise: (s: string) => string): boolean {
  return normalise(shown) === normalise(typed) && normalise(typed).split(' ').length === 24;
}

export type Lang = 'en' | 'zh';

/** Chinese when the browser's first language is Chinese, English otherwise. */
export function defaultLang(languages: readonly string[]): Lang {
  return (languages[0] ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
}
