/**
 * A minimal, strict XDR (RFC 4506) reader and writer over Uint8Array.
 *
 * The reader rejects what the network would never produce: non-zero padding,
 * booleans and optional flags other than 0 or 1, lengths over a type's
 * maximum, and (in `decodeXdr`) trailing bytes.
 */
import { base64 } from '@scure/base';
import { ManateeError } from '../errors.ts';

export class XdrError extends ManateeError {
  constructor(message: string) {
    super('invalid-xdr', message);
    this.name = 'XdrError';
  }
}

const U32_MAX = 0xffffffff;
const U64_MAX = (1n << 64n) - 1n;
const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;

export class XdrWriter {
  private chunks: Uint8Array[] = [];
  private length = 0;

  private push(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.length += bytes.length;
  }

  u32(value: number): this {
    if (!Number.isInteger(value) || value < 0 || value > U32_MAX)
      throw new XdrError(`u32 out of range: ${value}`);
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, value);
    this.push(b);
    return this;
  }

  i32(value: number): this {
    if (!Number.isInteger(value) || value < -0x80000000 || value > 0x7fffffff) {
      throw new XdrError(`i32 out of range: ${value}`);
    }
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, value);
    this.push(b);
    return this;
  }

  u64(value: bigint): this {
    if (typeof value !== 'bigint' || value < 0n || value > U64_MAX) throw new XdrError('u64 out of range');
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, value);
    this.push(b);
    return this;
  }

  i64(value: bigint): this {
    if (typeof value !== 'bigint' || value < I64_MIN || value > I64_MAX)
      throw new XdrError('i64 out of range');
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, value);
    this.push(b);
    return this;
  }

  bool(value: boolean): this {
    return this.u32(value ? 1 : 0);
  }

  /** Fixed-length opaque. */
  fixed(bytes: Uint8Array, length: number): this {
    if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
      throw new XdrError(`expected ${length} bytes`);
    }
    this.push(bytes.slice());
    return this.pad(length);
  }

  /** Variable-length opaque or string, with a maximum length. */
  var(bytes: Uint8Array, max = U32_MAX): this {
    if (!(bytes instanceof Uint8Array)) throw new XdrError('expected bytes');
    if (bytes.length > max) throw new XdrError(`${bytes.length} bytes exceeds the maximum ${max}`);
    this.u32(bytes.length);
    this.push(bytes.slice());
    return this.pad(bytes.length);
  }

  /** Bytes already in XDR form. */
  raw(bytes: Uint8Array): this {
    this.push(bytes.slice());
    return this;
  }

  private pad(length: number): this {
    const padding = (4 - (length % 4)) % 4;
    if (padding > 0) this.push(new Uint8Array(padding));
    return this;
  }

  toBytes(): Uint8Array {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

export class XdrReader {
  private offset = 0;
  private readonly bytes: Uint8Array;
  private readonly view: DataView;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get position(): number {
    return this.offset;
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  private need(n: number): void {
    if (this.remaining < n) throw new XdrError('unexpected end of XDR');
  }

  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.offset);
    this.offset += 4;
    return v;
  }

  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.offset);
    this.offset += 4;
    return v;
  }

  u64(): bigint {
    this.need(8);
    const v = this.view.getBigUint64(this.offset);
    this.offset += 8;
    return v;
  }

  i64(): bigint {
    this.need(8);
    const v = this.view.getBigInt64(this.offset);
    this.offset += 8;
    return v;
  }

  bool(): boolean {
    const v = this.u32();
    if (v > 1) throw new XdrError(`invalid bool ${v}`);
    return v === 1;
  }

  /** The 0/1 flag of an optional value. */
  optional(): boolean {
    const v = this.u32();
    if (v > 1) throw new XdrError(`invalid optional flag ${v}`);
    return v === 1;
  }

  fixed(length: number): Uint8Array {
    this.need(length);
    const out = this.bytes.slice(this.offset, this.offset + length);
    this.offset += length;
    this.skipPadding(length);
    return out;
  }

  var(max = U32_MAX): Uint8Array {
    const length = this.u32();
    if (length > max) throw new XdrError(`length ${length} exceeds the maximum ${max}`);
    return this.fixed(length);
  }

  /** Length prefix of a variable-length array, checked against what is left. */
  arrayLength(max = U32_MAX): number {
    const length = this.u32();
    if (length > max) throw new XdrError(`array length ${length} exceeds the maximum ${max}`);
    // Every element takes at least 4 bytes.
    if (length > this.remaining / 4) throw new XdrError('array longer than the remaining XDR');
    return length;
  }

  private skipPadding(length: number): void {
    const padding = (4 - (length % 4)) % 4;
    this.need(padding);
    for (let i = 0; i < padding; i++) {
      if (this.bytes[this.offset + i] !== 0) throw new XdrError('non-zero XDR padding');
    }
    this.offset += padding;
  }

  /** The bytes from `start` to the current position. */
  since(start: number): Uint8Array {
    return this.bytes.slice(start, this.offset);
  }
}

/** Decodes a whole buffer with `read`; trailing bytes are an error. */
export function decodeXdr<T>(bytes: Uint8Array, read: (r: XdrReader) => T): T {
  const reader = new XdrReader(bytes);
  const value = read(reader);
  if (reader.remaining !== 0) throw new XdrError(`${reader.remaining} trailing bytes after XDR value`);
  return value;
}

export function encodeXdr(write: (w: XdrWriter) => void): Uint8Array {
  const writer = new XdrWriter();
  write(writer);
  return writer.toBytes();
}

/** Standard base64 (with padding), as RPC servers use for XDR. */
export function base64Encode(bytes: Uint8Array): string {
  return base64.encode(bytes);
}

export function base64Decode(text: string): Uint8Array {
  try {
    return base64.decode(text);
  } catch {
    throw new XdrError('invalid base64');
  }
}
