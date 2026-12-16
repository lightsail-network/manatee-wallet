// A text too long for one QR code, as a series of parts (spec/formats.md,
// section 15). Knows nothing of what the text is.

const PREFIX = 'MANATEE-PART-1.';
const MAX_PARTS = 100;
const MAX_PIECE = 1000;
const MAX_TEXT = 100_000;
const PART = /^MANATEE-PART-1\.([0-9a-f]{8})\.([1-9][0-9]{0,2})\.([1-9][0-9]{0,2})\.([\x21-\x7e]{1,1000})$/;

/** CRC-32 (IEEE 802.3) of an ASCII text, as 8 lowercase hex digits. */
export function crc32(text: string): string {
  let crc = ~0;
  for (let i = 0; i < text.length; i += 1) {
    crc ^= text.charCodeAt(i);
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (~crc >>> 0).toString(16).padStart(8, '0');
}

/** Whether a scanned text is meant as a part (well formed or not), not a text of its own. */
export function isPart(text: string): boolean {
  return text.startsWith(PREFIX);
}

/** The text in as few parts as pieces of up to `maxPiece` characters allow (at least 2), all within a character of the same size. */
export function splitIntoParts(text: string, maxPiece: number): string[] {
  if (!/^[\x21-\x7e]{2,}$/.test(text) || text.length > MAX_TEXT) throw new RangeError('not a text for parts');
  if (!Number.isInteger(maxPiece) || maxPiece < 1 || maxPiece > MAX_PIECE) throw new RangeError('piece size');
  const total = Math.max(2, Math.ceil(text.length / maxPiece));
  if (total > MAX_PARTS) throw new RangeError('too many parts');
  const check = crc32(text);
  const parts: string[] = [];
  for (let i = 0; i < total; i += 1) {
    const piece = text.slice(Math.floor((i * text.length) / total), Math.floor(((i + 1) * text.length) / total));
    parts.push(`${PREFIX}${check}.${i + 1}.${total}.${piece}`);
  }
  return parts;
}

export type PartResult =
  /** Not a well-formed part: nothing changed. */
  | { kind: 'refused' }
  /** `read` of `total` parts so far. */
  | { kind: 'partial'; read: number; total: number }
  | { kind: 'complete'; text: string };

/** Collects parts in any order until it has a whole text. */
export class PartCollector {
  private check = '';
  private pieces: (string | undefined)[] = [];
  private read = 0;

  /** How far the series is, or null before its first part. */
  progress(): { read: number; total: number } | null {
    return this.read > 0 ? { read: this.read, total: this.pieces.length } : null;
  }

  add(text: string): PartResult {
    const match = PART.exec(text);
    if (!match) return { kind: 'refused' };
    const [, check = '', indexText = '', totalText = '', piece = ''] = match;
    const index = Number(indexText);
    const total = Number(totalText);
    if (total < 2 || total > MAX_PARTS || index > total) return { kind: 'refused' };
    // A part of another series starts again.
    if (check !== this.check || total !== this.pieces.length) this.restart(check, total);
    if (this.pieces[index - 1] === undefined) {
      this.pieces[index - 1] = piece;
      this.read += 1;
    }
    if (this.read < total) return { kind: 'partial', read: this.read, total };
    const whole = this.pieces.join('');
    if (crc32(whole) !== check) {
      // Mixed up or misread: drop them all.
      this.restart(check, total);
      return { kind: 'partial', read: 0, total };
    }
    return { kind: 'complete', text: whole };
  }

  private restart(check: string, total: number): void {
    this.check = check;
    this.pieces = new Array<string | undefined>(total).fill(undefined);
    this.read = 0;
  }
}
