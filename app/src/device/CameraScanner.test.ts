import { describe, expect, it, vi } from 'vitest';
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

  it('keeps a scan shown in the page marked inline, also when there is no camera', async () => {
    const scanner = new CameraScanner({ getUserMedia: () => Promise.reject(new DOMException('denied', 'NotAllowedError')), decoder: async () => async () => null });
    const scanning = scanner.scan('pairing-code', { inline: true });
    expect(scanner.session()?.inline).toBe(true);
    await settle();
    expect(scanner.session()).toMatchObject({ inline: true, problem: 'camera' });
    scanner.session()?.cancel();
    expect(await scanning).toBeNull();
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
});
