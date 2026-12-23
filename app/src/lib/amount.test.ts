import { describe, expect, it } from 'vitest';
import { formatQuote, formatUnits, formatXlm, MAX_STROOPS, parseXlm, toInputValue, xlm } from './amount';

describe('parseXlm', () => {
  it('reads whole and decimal amounts as stroops', () => {
    expect(parseXlm('25')).toEqual({ ok: true, stroops: 250_000_000n });
    expect(parseXlm('25.50')).toEqual({ ok: true, stroops: 255_000_000n });
    expect(parseXlm('.5')).toEqual({ ok: true, stroops: 5_000_000n });
    expect(parseXlm('7.')).toEqual({ ok: true, stroops: 70_000_000n });
    expect(parseXlm('0.0000001')).toEqual({ ok: true, stroops: 1n });
  });

  it('ignores thousands separators and surrounding space', () => {
    expect(parseXlm(' 1,284.50 ')).toEqual({ ok: true, stroops: 12_845_000_000n });
  });

  it('takes a dot as the decimal point and refuses any comma that is not a thousands group', () => {
    // A keyboard whose decimal key is a comma: 1,5 means 1.5, never 15.
    expect(parseXlm('1,5')).toEqual({ ok: false, reason: 'comma' });
    expect(parseXlm('1,25')).toEqual({ ok: false, reason: 'comma' });
    expect(parseXlm('0,5')).toEqual({ ok: false, reason: 'comma' });
    expect(parseXlm('12,34.5')).toEqual({ ok: false, reason: 'comma' });
    expect(parseXlm('1,2345')).toEqual({ ok: false, reason: 'comma' });
    expect(parseXlm('1234,567')).toEqual({ ok: false, reason: 'comma' });
    expect(parseXlm(',5')).toEqual({ ok: false, reason: 'comma' });
    expect(parseXlm('1,000,')).toEqual({ ok: false, reason: 'comma' });
    expect(parseXlm('1.5,0')).toEqual({ ok: false, reason: 'comma' });
    expect(parseXlm('1,000')).toEqual({ ok: true, stroops: 10_000_000_000n });
    expect(parseXlm('12,345,678.9')).toEqual({ ok: true, stroops: 123_456_789_000_000n });
  });

  it('never goes through floating point', () => {
    // 0.1 + 0.2 style trouble cannot happen: these are exact.
    expect(parseXlm('0.3')).toEqual({ ok: true, stroops: 3_000_000n });
    expect(parseXlm('922337203685.4775807')).toEqual({ ok: true, stroops: MAX_STROOPS });
  });

  it('says what is wrong', () => {
    expect(parseXlm('')).toEqual({ ok: false, reason: 'empty' });
    expect(parseXlm('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(parseXlm('.')).toEqual({ ok: false, reason: 'not-a-number' });
    expect(parseXlm('abc')).toEqual({ ok: false, reason: 'not-a-number' });
    expect(parseXlm('-5')).toEqual({ ok: false, reason: 'not-a-number' });
    expect(parseXlm('1e3')).toEqual({ ok: false, reason: 'not-a-number' });
    expect(parseXlm('1.2.3')).toEqual({ ok: false, reason: 'not-a-number' });
    expect(parseXlm('1.12345678')).toEqual({ ok: false, reason: 'too-many-decimals' });
    expect(parseXlm('0')).toEqual({ ok: false, reason: 'zero' });
    expect(parseXlm('0.0000000')).toEqual({ ok: false, reason: 'zero' });
    expect(parseXlm('922337203685.4775808')).toEqual({ ok: false, reason: 'too-large' });
    expect(parseXlm('9'.repeat(400))).toEqual({ ok: false, reason: 'too-large' });
  });
});

describe('formatXlm', () => {
  it('shows two decimals at least and groups thousands', () => {
    expect(formatXlm(xlm(1284, 5_000_000))).toBe('1,284.50');
    expect(formatXlm(xlm(40))).toBe('40.00');
    expect(formatXlm(0n)).toBe('0.00');
    expect(formatXlm(xlm(1_000_000))).toBe('1,000,000.00');
  });

  it('keeps every significant decimal up to seven', () => {
    expect(formatXlm(1n)).toBe('0.0000001');
    expect(formatXlm(xlm(0, 6_800_000))).toBe('0.68');
    expect(formatXlm(xlm(3, 1_234_567))).toBe('3.1234567');
  });

  it('can drop decimals and separators', () => {
    expect(formatXlm(xlm(5), { minDecimals: 0 })).toBe('5');
    expect(formatXlm(xlm(1284, 5_000_000), { group: '' })).toBe('1284.50');
    expect(formatXlm(xlm(3, 1_234_567), { maxDecimals: 2 })).toBe('3.12');
    expect(formatXlm(-xlm(2))).toBe('-2.00');
  });

  it('round-trips through the input form', () => {
    expect(toInputValue(xlm(1284, 5_000_000))).toBe('1284.50');
    for (const value of [1n, xlm(1284, 5_000_000), MAX_STROOPS, xlm(25)]) {
      const parsed = parseXlm(toInputValue(value));
      expect(parsed).toEqual({ ok: true, stroops: value });
    }
  });
});

describe('formatUnits', () => {
  it('writes an amount of a token of any number of decimals', () => {
    expect(formatUnits(14_363_372n, 7)).toBe('1.4363372');
    expect(formatUnits(1_500n, 3)).toBe('1.50');
    expect(formatUnits(1_234_567n, 0, { minDecimals: 0 })).toBe('1,234,567');
    expect(formatUnits(5n, 18)).toBe('0.000000000000000005');
    expect(formatUnits(-2_000_000n, 6)).toBe('-2.00');
  });
});

describe('formatQuote', () => {
  it('shows six digits at most, a leading zero among them, and two decimals at least', () => {
    expect(formatQuote(574_313_084n)).toBe('57.4313');
    expect(formatQuote(12_345_678n)).toBe('1.23456');
    expect(formatQuote(1_148_626n)).toBe('0.11486');
    expect(formatQuote(68_959n)).toBe('0.0068959');
    expect(formatQuote(1n)).toBe('0.0000001');
    expect(formatQuote(xlm(500))).toBe('500.00');
    expect(formatQuote(0n)).toBe('0.00');
  });

  it('keeps two decimals of an amount with more digits before the point', () => {
    expect(formatQuote(1_228_403_599_999n)).toBe('122,840.35');
    expect(formatQuote(xlm(9_876_543, 2_199_999))).toBe('9,876,543.21');
  });

  it('cuts and never rounds up', () => {
    expect(formatQuote(579_999_999n)).toBe('57.9999');
    expect(formatQuote(9_999_999n)).toBe('0.99999');
    expect(formatQuote(99_999_999_999n)).toBe('9,999.99');
  });

  it('writes the separators it is given, and a rate of more decimals than an asset has', () => {
    expect(formatQuote(1_228_403_599_999n, { group: '.', decimal: ',' })).toBe('122.840,35');
    // 1 AQUA in BTC: under the smallest amount of BTC there is.
    expect(formatQuote(405_678n, {}, 14)).toBe('0.0000000040567');
  });
});
