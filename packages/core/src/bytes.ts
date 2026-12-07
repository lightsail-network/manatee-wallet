import { bytesToHex, concatBytes, hexToBytes, randomBytes } from '@noble/hashes/utils.js';

export { bytesToHex, concatBytes, hexToBytes };

/** Overwrites each buffer with zeros. Use it on seeds and private keys once they are no longer needed. */
export function wipe(...buffers: ReadonlyArray<Uint8Array | undefined>): void {
  for (const buffer of buffers) buffer?.fill(0);
}

/** `count` bytes from `crypto.getRandomValues`. */
export function secureRandomBytes(count: number): Uint8Array {
  return randomBytes(count);
}

/** Constant-time when the lengths are equal. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** The bytes of a domain string. All spec strings are ASCII, so this is also their UTF-8. */
export function ascii(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c > 0x7f) throw new RangeError('domain strings must be ASCII');
    out[i] = c;
  }
  return out;
}

/** Big-endian unsigned 32-bit integer, as XDR writes it. */
export function u32be(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError('u32 out of range');
  }
  return new Uint8Array([value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}
