import { describe, expect, it, vi } from 'vitest';
import { splitIntoParts } from '../lib/qrParts';
import { CameraScanner } from './CameraScanner';

function fakeStream() {
  const track = { stop: vi.fn() };
  return { stream: { getTracks: () => [track] } as unknown as MediaStream, track };
}

function fakeVideo(): HTMLVideoElement {
  const video = document.createElement('video');
  video.play = vi.fn(() => Promise.resolve());
  return video;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
}

describe('the camera scanner', () => {
  it('reads a code, then stops the camera and closes', async () => {
    const { stream, track } = fakeStream();
    const reads = [null, null, 'GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM '];
    const scanner = new CameraScanner({ getUserMedia: () => Promise.resolve(stream), decoder: async () => async () => reads.shift() ?? null, intervalMs: 0 });
    const scanning = scanner.scan('address');
    const session = scanner.session();
    expect(session?.purpose).toBe('address');
    session?.attach(fakeVideo());
    expect(await scanning).toBe('GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM');
    expect(track.stop).toHaveBeenCalled();
    expect(scanner.session()).toBeNull();
  });

  it('says when there is no camera, and gives nothing back once closed', async () => {
    const scanner = new CameraScanner({ getUserMedia: () => Promise.reject(new DOMException('denied', 'NotAllowedError')), decoder: async () => async () => null });
    const scanning = scanner.scan('pairing-code');
    await settle();
    expect(scanner.session()?.problem).toBe('camera');
    scanner.session()?.cancel();
    expect(await scanning).toBeNull();
    expect(scanner.session()).toBeNull();
  });

  it('stops the camera when cancelled, also if it opens only afterwards', async () => {
    const { stream, track } = fakeStream();
    let open: (s: MediaStream) => void = () => undefined;
    const scanner = new CameraScanner({ getUserMedia: () => new Promise((resolve) => (open = resolve)), decoder: async () => async () => null });
    const scanning = scanner.scan('add-request');
    scanner.session()?.cancel();
    expect(await scanning).toBeNull();
    open(stream);
    await settle();
    expect(track.stop).toHaveBeenCalled();
  });

  it('collects a series of codes, missed and repeated parts and all, and gives back the whole text', async () => {
    const { stream, track } = fakeStream();
    const text = 'MANATEE-ADD-1.' + 'AbC-_9'.repeat(900);
    const parts = splitIntoParts(text, 680);
    expect(parts).toHaveLength(8);
    // The camera misses some moments, misreads one, sees some parts more than once, and catches the rest in the next round.
    const frames = [null, parts[2], parts[2], null, parts[5], parts[0], 'MANATEE-PART-1.misread', parts[5], parts[7], null, parts[1], parts[3], parts[3], parts[6], parts[4]];
    const seen: unknown[] = [];
    const scanner = new CameraScanner({ getUserMedia: () => Promise.resolve(stream), decoder: async () => async () => frames.shift() ?? null, intervalMs: 0, partIntervalMs: 0 });
    const scanning = scanner.scan('add-request');
    scanner.subscribe(() => seen.push(scanner.session()?.progress));
    scanner.session()?.attach(fakeVideo());
    expect(await scanning).toBe(text);
    expect(frames).toEqual([]);
    expect(track.stop).toHaveBeenCalled();
    expect(scanner.session()).toBeNull();
    // Told once per new part, never for a repeat.
    expect(seen).toEqual([...[1, 2, 3, 4, 5, 6, 7].map((read) => ({ read, total: 8 })), undefined]);
  });

  it('ends at once on a plain code, also in the middle of a series', async () => {
    const { stream } = fakeStream();
    const parts = splitIntoParts('A'.repeat(1_000), 680);
    const frames = [parts[0], ' GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM'];
    const scanner = new CameraScanner({ getUserMedia: () => Promise.resolve(stream), decoder: async () => async () => frames.shift() ?? null, intervalMs: 0, partIntervalMs: 0 });
    const scanning = scanner.scan('address');
    scanner.session()?.attach(fakeVideo());
    expect(await scanning).toBe('GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM');
  });

  it('looks more often once the first part is read', async () => {
    const { stream } = fakeStream();
    const parts = splitIntoParts('A'.repeat(1_000), 680);
    const frames: (string | null)[] = [null, parts[0]!, null];
    const looks: number[] = [];
    vi.useFakeTimers();
    try {
      const scanner = new CameraScanner({ getUserMedia: () => Promise.resolve(stream), decoder: async () => async () => (looks.push(Date.now()), frames.shift() ?? null) });
      void scanner.scan('add-request');
      scanner.session()?.attach(fakeVideo());
      await vi.advanceTimersByTimeAsync(400);
      scanner.session()?.cancel();
      const gaps = looks.slice(1).map((t, i) => t - looks[i]!);
      expect(gaps.slice(0, 3)).toEqual([150, 40, 40]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops part way through a series when cancelled, and gives nothing back', async () => {
    const { stream, track } = fakeStream();
    const parts = splitIntoParts('A'.repeat(2_000), 680);
    let shown = 0;
    const scanner = new CameraScanner({ getUserMedia: () => Promise.resolve(stream), decoder: async () => async () => parts[shown++ % 2] ?? null, intervalMs: 0, partIntervalMs: 0 });
    const scanning = scanner.scan('add-request');
    scanner.session()?.attach(fakeVideo());
    await settle();
    expect(scanner.session()?.progress).toEqual({ read: 2, total: 3 });
    scanner.session()?.cancel();
    expect(await scanning).toBeNull();
    expect(track.stop).toHaveBeenCalled();
    expect(scanner.session()).toBeNull();
  });
});
