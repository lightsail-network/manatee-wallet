import { act, render } from '@testing-library/react';
import jsQR from 'jsqr';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import { PartCollector } from '../../lib/qrParts';
import { QrCode, qrCodes, qrPath, qrTexts } from './QrCode';

afterEach(() => {
  vi.useRealTimers();
});

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** An add request of an ML-DSA-87 passkey's length: the prefix and base64url. */
function longRequest(length: number): string {
  let text = 'MANATEE-ADD-1.';
  let seed = 7;
  while (text.length < length) {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    text += BASE64URL[seed % 64];
  }
  return text;
}

/** The drawn path as a picture, 4 pixels a module with a quiet zone, read by jsQR. */
function decode({ size, path }: { size: number; path: string }): string | null {
  const scale = 4;
  const side = (size + 8) * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const [, x, y] of path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    for (let dy = 0; dy < scale; dy += 1) {
      for (let dx = 0; dx < scale; dx += 1) {
        const at = (((Number(y) + 4) * scale + dy) * side + (Number(x) + 4) * scale + dx) * 4;
        pixels[at] = pixels[at + 1] = pixels[at + 2] = 0;
      }
    }
  }
  return jsQR(pixels, side, side)?.data ?? null;
}

function shownPath(container: HTMLElement): string {
  return container.querySelector('path')?.getAttribute('d') ?? '';
}

describe('QrCode', () => {
  it('draws a text of up to 800 characters as one code at level M, as before', () => {
    const request = longRequest(550);
    const { container } = render(
      <I18nProvider locale="en">
        <QrCode value={request} />
      </I18nProvider>,
    );
    const one = qrPath(request);
    expect(qrCodes(request)).toEqual([one]);
    expect(container.innerHTML).toBe(
      `<div class="qr"><svg viewBox="0 0 ${one.size} ${one.size}" role="img" aria-label="QR code" shape-rendering="crispEdges"><path fill="#0f4c5c" d="${one.path}"></path></svg></div>`,
    );
    expect(decode(one)).toBe(request);
    expect(qrCodes(longRequest(800))).toHaveLength(1);
    expect(qrCodes(longRequest(801))).toHaveLength(2);
  });

  it("draws an ML-DSA-87 passkey's request as codes of one size that read back to the text", () => {
    const request = longRequest(10_000);
    const codes = qrCodes(request);
    expect(codes).toHaveLength(21);
    // Version 15 at level L for every part.
    expect(new Set(codes.map((c) => c.size))).toEqual(new Set([77]));
    const collector = new PartCollector();
    let joined: string | null = null;
    for (const code of [...codes].reverse()) {
      const text = decode(code);
      expect(text).toMatch(/^MANATEE-PART-1\./);
      const result = collector.add(text!);
      if (result.kind === 'complete') joined = result.text;
    }
    expect(joined).toBe(request);
  });

  it('keeps 100 parts of 480 characters at version 15', () => {
    const codes = qrCodes(longRequest(48_000));
    expect(codes).toHaveLength(100);
    expect(new Set(codes.map((c) => c.size))).toEqual(new Set([77]));
  });

  it('makes the parts longer rather than more than 100, up to 900 characters', () => {
    const just = qrTexts(longRequest(48_001));
    expect(just).toHaveLength(100);
    expect(Math.max(...just.map((p) => p.split('.').slice(4).join('.').length))).toBe(481);
    // 200 contacts come to about 82,000 characters.
    const contacts = longRequest(82_000);
    const parts = qrTexts(contacts);
    expect(parts).toHaveLength(100);
    expect(new Set(parts.map((p) => p.split('.').slice(4).join('.').length))).toEqual(new Set([820]));
    const most = qrTexts(longRequest(90_000));
    expect(most).toHaveLength(100);
    expect(new Set(most.map((p) => p.split('.').slice(4).join('.').length))).toEqual(new Set([900]));
    expect(() => qrTexts(longRequest(90_001))).toThrow(RangeError);
  });

  it('draws 100 parts of 900 characters at version 22 at most, and they read back to the text', () => {
    const text = longRequest(90_000);
    const codes = qrCodes(text);
    expect(codes).toHaveLength(100);
    const sizes = new Set(codes.map((c) => c.size));
    expect(sizes.size).toBe(1);
    expect(([...sizes][0]! - 17) / 4).toBeLessThanOrEqual(22);
    const collector = new PartCollector();
    let joined: string | null = null;
    for (const code of codes) {
      const result = collector.add(decode(code)!);
      if (result.kind === 'complete') joined = result.text;
    }
    expect(joined).toBe(text);
    // Drawing and reading 100 large codes takes a few seconds, more on a busy machine.
  }, 30_000);

  it('shows each part for 200 ms, every part once a round, and stops when it goes', () => {
    vi.useFakeTimers();
    const clear = vi.spyOn(globalThis, 'clearInterval');
    const request = longRequest(5_300);
    const paths = qrCodes(request).map((c) => c.path);
    expect(paths).toHaveLength(12);
    const { container, unmount } = render(
      <I18nProvider locale="en">
        <QrCode value={request} />
      </I18nProvider>,
    );
    for (let round = 0; round < 3; round += 1) {
      const seen = new Set<number>();
      for (let i = 0; i < 12; i += 1) {
        seen.add(paths.indexOf(shownPath(container)));
        act(() => vi.advanceTimersByTime(200));
      }
      expect(seen).toEqual(new Set(paths.keys()));
    }
    unmount();
    expect(clear).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts over with a new text, and stands still with a short one', () => {
    vi.useFakeTimers();
    const first = longRequest(2_000);
    const { container, rerender } = render(
      <I18nProvider locale="en">
        <QrCode value={first} />
      </I18nProvider>,
    );
    const second = `${longRequest(3_000)}x`;
    rerender(
      <I18nProvider locale="en">
        <QrCode value={second} />
      </I18nProvider>,
    );
    expect(vi.getTimerCount()).toBe(1);
    const parts = qrCodes(second).map((c) => c.path);
    for (let i = 0; i < 10; i += 1) {
      expect(parts).toContain(shownPath(container));
      act(() => vi.advanceTimersByTime(200));
    }
    const short = longRequest(550);
    rerender(
      <I18nProvider locale="en">
        <QrCode value={short} />
      </I18nProvider>,
    );
    expect(vi.getTimerCount()).toBe(0);
    expect(shownPath(container)).toBe(qrPath(short).path);
  });
});
