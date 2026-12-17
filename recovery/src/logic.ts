/** The page's logic that does not touch the DOM or the network. */
import { NETWORK_PASSPHRASE, RECOVERY_CODE_WORDLIST, normaliseRecoveryCode } from '@manatee/core';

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

/**
 * An amount in the token's units, never rounded: thousands separated, at
 * least `minDecimals` places (fewer when the token has fewer), trailing zeros
 * beyond them dropped.
 */
export function formatAmount(value: bigint, decimals: number, minDecimals = 0): string {
  const neg = value < 0n;
  const v = neg ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = (v / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let frac = decimals === 0 ? '' : (v % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  const min = Math.min(minDecimals, decimals);
  if (frac.length < min) frac = frac.padEnd(min, '0');
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}

/** As the wallet shows amounts: at least two decimals, every one there is. */
export function showAmount(value: bigint, decimals: number): string {
  return formatAmount(value, decimals, 2);
}

/** As the wallet's home shows its balance: two decimals, cut toward zero (never more than there is). */
export function showBalance(value: bigint, decimals: number): string {
  const cut = decimals > 2 ? (value / 10n ** BigInt(decimals - 2)) * 10n ** BigInt(decimals - 2) : value;
  return formatAmount(cut, decimals, 2);
}

/** An amount as typed into the amount field: no separators. */
export function plainAmount(value: bigint, decimals: number): string {
  return formatAmount(value, decimals).replace(/,/g, '');
}

/** The balance's width in digits (separators count about half a digit), for the stylesheet to size it. */
export function amountDigits(text: string): number {
  return Math.max([...text].reduce((n, c) => n + (/\d/.test(c) ? 1 : 0.5), 0), 6);
}

/** `GABC…WXYZ`, as the wallet shortens an address or a hash. */
export function shorten(text: string): string {
  return text.length <= 9 ? text : `${text.slice(0, 4)}…${text.slice(-4)}`;
}

const WORDS = new Set(RECOVERY_CODE_WORDLIST);

/** Whether one box holds a word of the list (after the same normalisation as the whole code). An empty box is not unknown. */
export function isKnownWord(word: string): boolean {
  const w = normaliseRecoveryCode(word);
  return w === '' || WORDS.has(w);
}

/**
 * What a paste or a typed space puts into the boxes: the words it carries,
 * from the first box when it holds the whole code, else from the box it went
 * into. Null for a single word (left to the box itself).
 */
export function spreadWords(text: string, box: number, boxes = 24): { readonly from: number; readonly words: readonly string[] } | null {
  const words = text.trim().split(/\s+/).filter((w) => w !== '');
  if (words.length < 2) return null;
  const from = words.length >= boxes ? 0 : box;
  return { from, words: words.slice(0, boxes - from) };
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

/** Where a transaction can be looked at, on the networks StellarExpert shows; null on others. */
export function explorerLink(passphrase: string, hash: string): string | null {
  const net = passphrase === NETWORK_PASSPHRASE.mainnet ? 'public' : passphrase === NETWORK_PASSPHRASE.testnet ? 'testnet' : null;
  return net === null ? null : `https://stellar.expert/explorer/${net}/tx/${hash}`;
}

/**
 * The name a token gives itself, made safe to show: control and separator
 * characters become spaces, at most 24 characters. Still only what the
 * contract says.
 */
export function tokenName(symbol: string): string {
  const clean = [...symbol.replace(/[\p{C}\p{Z}]+/gu, ' ').trim()];
  return clean.length > 24 ? `${clean.slice(0, 23).join('')}…` : clean.join('');
}
