import { describe, expect, it } from 'vitest';
import { crc32, isPart, PartCollector, splitIntoParts } from './qrParts';

/** A printable text without spaces, the same for the same length. */
function sample(length: number): string {
  let text = '';
  for (let i = 0; i < length; i += 1) text += String.fromCharCode(0x21 + ((i * 7919) % 94));
  return text;
}

function collect(parts: string[]): string | null {
  const collector = new PartCollector();
  for (const part of parts) {
    const result = collector.add(part);
    if (result.kind === 'complete') return result.text;
  }
  return null;
}

describe('a text in parts', () => {
  it('checks with CRC-32 as zip and PNG do', () => {
    expect(crc32('123456789')).toBe('cbf43926');
    expect(crc32('')).toBe('00000000');
    expect(crc32('a')).toBe('e8b7be43');
  });

  it('splits evenly, in as few parts as the piece size allows, and joins again', () => {
    const text = sample(10_000);
    const parts = splitIntoParts(text, 680);
    expect(parts).toHaveLength(15);
    const pieces = parts.map((p) => p.split('.').slice(4).join('.'));
    expect(new Set(pieces.map((p) => p.length))).toEqual(new Set([666, 667]));
    expect(pieces.join('')).toBe(text);
    expect(parts[0]).toBe(`MANATEE-PART-1.${crc32(text)}.1.15.${pieces[0]}`);
    expect(parts.every(isPart)).toBe(true);
    expect(collect(parts)).toBe(text);
  });

  it('makes at least two parts', () => {
    expect(splitIntoParts('ab', 680)).toEqual([`MANATEE-PART-1.${crc32('ab')}.1.2.a`, `MANATEE-PART-1.${crc32('ab')}.2.2.b`]);
  });

  it('keeps a dot in a piece', () => {
    const text = 'MANATEE-ADD-1.' + sample(900) + '.end';
    expect(collect(splitIntoParts(text, 680))).toBe(text);
  });

  it('joins parts read in any order, with repeats', () => {
    const text = sample(5_300);
    const parts = splitIntoParts(text, 680);
    const collector = new PartCollector();
    expect(collector.progress()).toBeNull();
    const order = [3, 0, 3, 7, 5, 0, 1, 6, 2, 4];
    const results = order.map((i) => collector.add(parts[i]!));
    expect(results.slice(0, 3)).toEqual([
      { kind: 'partial', read: 1, total: 8 },
      { kind: 'partial', read: 2, total: 8 },
      { kind: 'partial', read: 2, total: 8 },
    ]);
    expect(results.at(-1)).toEqual({ kind: 'complete', text });
  });

  it('starts again on a part of another series', () => {
    const first = splitIntoParts(sample(2_000), 680);
    const second = splitIntoParts(sample(2_001), 680);
    const collector = new PartCollector();
    collector.add(first[0]!);
    collector.add(first[1]!);
    expect(collector.add(second[0]!)).toEqual({ kind: 'partial', read: 1, total: 3 });
    expect(collector.add(first[2]!)).toEqual({ kind: 'partial', read: 1, total: 3 });
    // The same check with another total is another series too.
    const other = second[1]!.replace('.2.3.', '.2.4.');
    expect(collector.add(other)).toEqual({ kind: 'partial', read: 1, total: 4 });
  });

  it('drops all it has and starts again when the joined text fails its check', () => {
    const text = sample(2_000);
    const parts = splitIntoParts(text, 680);
    const misread = parts[1]!.slice(0, -1) + (parts[1]!.endsWith('A') ? 'B' : 'A');
    const collector = new PartCollector();
    collector.add(parts[0]!);
    collector.add(misread);
    expect(collector.add(parts[2]!)).toEqual({ kind: 'partial', read: 0, total: 3 });
    expect(collector.progress()).toBeNull();
    collector.add(parts[2]!);
    collector.add(parts[0]!);
    expect(collector.add(parts[1]!)).toEqual({ kind: 'complete', text });
  });

  it('refuses malformed parts and changes nothing', () => {
    const collector = new PartCollector();
    collector.add(`MANATEE-PART-1.0badc0de.1.3.abc`);
    const check = '0badc0de';
    const bad = [
      'GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM',
      `MANATEE-PART-1.0BADC0DE.2.3.abc`,
      `MANATEE-PART-1.badc0de.2.3.abc`,
      `MANATEE-PART-1.${check}.02.3.abc`,
      `MANATEE-PART-1.${check}.2.03.abc`,
      `MANATEE-PART-1.${check}.0.3.abc`,
      `MANATEE-PART-1.${check}.4.3.abc`,
      `MANATEE-PART-1.${check}.1.1.abc`,
      `MANATEE-PART-1.${check}.1.101.abc`,
      `MANATEE-PART-1.${check}.2.3.`,
      `MANATEE-PART-1.${check}.2.3.a c`,
      `MANATEE-PART-1.${check}.2.3.abc\n`,
      `MANATEE-PART-1.${check}.2.3.é`,
      `MANATEE-PART-1.${check}.2.3.${'a'.repeat(1001)}`,
      `MANATEE-PART-1.${check}.2.3`,
      `MANATEE-PART-2.${check}.2.3.abc`,
      `manatee-part-1.${check}.2.3.abc`,
    ];
    for (const part of bad) expect(collector.add(part), part).toEqual({ kind: 'refused' });
    expect(collector.progress()).toEqual({ read: 1, total: 3 });
    expect(isPart('GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM')).toBe(false);
    expect(isPart(`MANATEE-PART-1.${check}.4.3.abc`)).toBe(true);
  });

  it('takes the limits of the layout: 100 parts, pieces of 1,000, texts of 100,000', () => {
    const text = sample(100_000);
    const parts = splitIntoParts(text, 1000);
    expect(parts).toHaveLength(100);
    expect(collect(parts)).toBe(text);
    expect(() => splitIntoParts(sample(100_001), 1000)).toThrow(RangeError);
    expect(() => splitIntoParts(sample(68_001), 680)).toThrow(RangeError);
    expect(splitIntoParts(sample(68_000), 680)).toHaveLength(100);
    expect(() => splitIntoParts(sample(1_000), 1001)).toThrow(RangeError);
    expect(() => splitIntoParts('a', 680)).toThrow(RangeError);
    expect(() => splitIntoParts('a b', 680)).toThrow(RangeError);
  });
});
