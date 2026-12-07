import { describe, expect, it } from 'vitest';
import { fromBase64Url, toBase64Url } from './base64url';

describe('base64url', () => {
  it('matches RFC 4648 test vectors, unpadded', () => {
    const vectors: [string, string][] = [['', ''], ['f', 'Zg'], ['fo', 'Zm8'], ['foo', 'Zm9v'], ['foob', 'Zm9vYg'], ['fooba', 'Zm9vYmE'], ['foobar', 'Zm9vYmFy']];
    for (const [text, encoded] of vectors) {
      // Plain arrays: TextEncoder's Uint8Array comes from another realm under jsdom.
      const bytes = Uint8Array.from(new TextEncoder().encode(text));
      expect(toBase64Url(bytes)).toBe(encoded);
      expect(Array.from(fromBase64Url(encoded) ?? [])).toEqual(Array.from(bytes));
    }
  });

  it('uses the URL alphabet and round-trips every byte', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const text = toBase64Url(all);
    expect(text).not.toMatch(/[+/=]/);
    expect(fromBase64Url(text)).toEqual(all);
  });

  it('refuses what is not canonical', () => {
    expect(fromBase64Url('Zm9v=')).toBeNull();
    expect(fromBase64Url('Zm+v')).toBeNull();
    expect(fromBase64Url('Z')).toBeNull();
    expect(fromBase64Url('Zh')).toBeNull();
  });
});
