import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { CameraScanner } from '../../src/device/CameraScanner';
import { splitIntoParts } from '../../src/lib/qrParts';
import { SAMPLE_ACCOUNT } from '../../src/wallet/mock/fixtures';
import { click, heading, renderApp } from '../renderApp';

/** The camera runs inside the page's scanner box: a video there and "Stop camera" under it, nothing over the page. */
async function cameraInBox(): Promise<void> {
  await screen.findByRole('button', { name: 'Stop camera' });
  expect(document.querySelector('.scanner.live video')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
}
/** A camera that stays on until stopped, as a real one does while it finds no code. */
const CAMERA = { autoStart: 'wait' } as const;
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

describe('the camera on steps whose main action is scanning', () => {
  it('starts inside the box on joining, once: not again after Stop camera, and a tap still scans', async () => {
    const { scanner } = renderApp('/join', {}, 'en', undefined, 'mainnet', CAMERA);
    await heading('Add this device to your wallet');
    await cameraInBox();
    await click('Stop camera');
    await waitFor(() => expect(document.querySelector('.scanner video')).toBeNull());
    await settle();
    expect(scanner.started).toEqual([{ purpose: 'pairing-code', auto: true }]);
    expect(screen.getByText('Point the camera at the pairing code', { selector: '.scanner p' })).toBeTruthy();
    // Typing still works, and so does the tap on the scanner box.
    expect(screen.getByLabelText('Paste the pairing code')).toBeTruthy();
    await click('Point the camera at the pairing code');
    await heading('Create a passkey on this device');
    expect(scanner.started).toEqual([
      { purpose: 'pairing-code', auto: true },
      { purpose: 'pairing-code', auto: false },
    ]);
  });

  it('starts inside the box on the request step of adding another device, and stops when the step is left', async () => {
    const { scanner } = renderApp('/settings/add-device', { signedIn: true }, 'en', undefined, 'mainnet', CAMERA);
    await heading('Show this to your new device');
    expect(scanner.started).toEqual([]);
    await click('Scan the request');
    await heading("Scan the new device's request");
    await cameraInBox();
    await click('Stop camera');
    await waitFor(() => expect(document.querySelector('.scanner video')).toBeNull());
    await settle();
    expect(scanner.started).toEqual([{ purpose: 'add-request', auto: true }]);

    // A new entry into the step starts it again; leaving the step stops it.
    await click('Show the pairing code again');
    await heading('Show this to your new device');
    await click('Scan the request');
    await cameraInBox();
    expect(scanner.started).toHaveLength(2);
    await click('Show the pairing code again');
    await heading('Show this to your new device');
    expect(scanner.session()).toBeNull();
  });
});

/** The camera scanner with a fake camera: `code` is what it sees, `track` stops when the camera does. */
function fakeCamera(open = true) {
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const camera = { code: null as string | null, track, scanner: null as unknown as CameraScanner };
  camera.scanner = new CameraScanner({
    getUserMedia: () => (open ? Promise.resolve(stream) : Promise.reject(new DOMException('denied', 'NotAllowedError'))),
    decoder: async () => async () => camera.code,
    intervalMs: 1,
  });
  return camera;
}

describe("the camera for Send's address", () => {
  // jsdom plays no video.
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function openSend(camera: ReturnType<typeof fakeCamera>) {
    renderApp('/send', { signedIn: true }, 'en', undefined, 'mainnet', undefined, camera.scanner);
    await heading('Send XLM');
    expect(document.querySelector('.scanner')).toBeNull();
    await click('Scan QR code');
  }

  it('shows the camera in the form, under the address, and fills the address from the code', async () => {
    const camera = fakeCamera();
    await openSend(camera);
    await cameraInBox();
    expect(screen.getByLabelText('To').closest('.field')?.querySelector('.scanner.live')).toBeTruthy();
    expect(screen.getByText('Point the camera at the QR code', { selector: '.scan-live p' })).toBeTruthy();
    camera.code = ` ${SAMPLE_ACCOUNT.toLowerCase()} `;
    await waitFor(() => expect((screen.getByLabelText('To') as HTMLTextAreaElement).value).toBe(SAMPLE_ACCOUNT));
    expect(document.querySelector('.scanner')).toBeNull();
    expect(camera.track.stop).toHaveBeenCalled();
  });

  it('fills the preview from the first portrait frame, recentres after rotation and stops drawing on close', async () => {
    await openSend(fakeCamera());
    await cameraInBox();
    const video = document.querySelector<HTMLVideoElement>('.scanner video')!;
    const canvas = document.querySelector<HTMLCanvasElement>('.scanner canvas')!;
    const drawImage = vi.fn();
    Object.assign(canvas, { getContext: () => ({ drawImage }) });
    Object.defineProperty(video, 'readyState', { value: video.HAVE_CURRENT_DATA });
    let width = 360;
    let height = 640;
    Object.defineProperties(video, { videoWidth: { get: () => width }, videoHeight: { get: () => height } });
    // jsdom has no video frame callbacks, so the preview uses animation frames.
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(42);
    const cancel = vi.spyOn(window, 'cancelAnimationFrame');
    video.dispatchEvent(new Event('playing'));
    expect([canvas.width, canvas.height]).toEqual([360, 360]);
    expect(drawImage).toHaveBeenCalledWith(video, 0, 140, 360, 360, 0, 0, 360, 360);

    [width, height] = [height, width];
    frame.mock.calls[0]![0](0);
    expect(drawImage).toHaveBeenLastCalledWith(video, 140, 0, 360, 360, 0, 0, 360, 360);
    await click('Stop camera');
    expect(cancel).toHaveBeenCalledWith(42);
  });

  it('stops with Stop camera, the address left as it was', async () => {
    const camera = fakeCamera();
    await openSend(camera);
    await cameraInBox();
    await click('Stop camera');
    await waitFor(() => expect(document.querySelector('.scanner')).toBeNull());
    expect(camera.track.stop).toHaveBeenCalled();
    expect((screen.getByLabelText('To') as HTMLTextAreaElement).value).toBe('');
  });

  it('says so in the box when there is no camera, and closes', async () => {
    const camera = fakeCamera(false);
    await openSend(camera);
    expect(await screen.findByText('Could not open the camera', { selector: '.scanner p' })).toBeTruthy();
    expect(document.querySelector('.scanner video')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    await click('Close');
    await waitFor(() => expect(document.querySelector('.scanner')).toBeNull());
    expect(camera.scanner.session()).toBeNull();
  });

  it('stops the camera when the screen is left', async () => {
    const camera = fakeCamera();
    await openSend(camera);
    await cameraInBox();
    await click('Home', 'link');
    await heading('Balance');
    expect(camera.scanner.session()).toBeNull();
    expect(camera.track.stop).toHaveBeenCalled();
  });
});

describe('the camera on a request shown as a series of codes', () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('counts the parts under the camera, keeps the same video running, and checks the whole request', async () => {
    const camera = fakeCamera();
    const { service } = renderApp('/settings/add-device', { signedIn: true }, 'en', undefined, 'mainnet', undefined, camera.scanner);
    await heading('Show this to your new device');
    await click('Scan the request');
    await heading("Scan the new device's request");
    await cameraInBox();
    const video = document.querySelector('.scanner video');
    expect(screen.getByText('Point the camera at the request on the new device', { selector: '.scan-live p' })).toBeTruthy();

    // Small pieces, so that even a P-256 passkey's request makes several parts.
    const parts = splitIntoParts(await service.sampleQr('add-request'), 100);
    const total = parts.length;
    expect(total).toBeGreaterThan(3);
    camera.code = parts[1]!;
    expect(await screen.findByText(`1 of ${total} read`, { selector: '.scan-live p' })).toBeTruthy();
    camera.code = parts[0]!;
    expect(await screen.findByText(`2 of ${total} read`, { selector: '.scan-live p' })).toBeTruthy();
    // Progress changes nothing about the camera: the same video, started once.
    expect(document.querySelector('.scanner video')).toBe(video);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    expect(screen.getByText(`2 of ${total} read`).closest('[aria-live]')).toBeNull();

    for (const [i, part] of parts.slice(2, -1).entries()) {
      camera.code = part;
      await screen.findByText(`${i + 3} of ${total} read`, { selector: '.scan-live p' });
    }
    camera.code = parts.at(-1)!;
    await heading('The request checks out');
    expect(camera.track.stop).toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it('says how far it is in Chinese', async () => {
    const camera = fakeCamera();
    const { service } = renderApp('/settings/add-device', { signedIn: true }, 'zh', undefined, 'mainnet', undefined, camera.scanner);
    await screen.findByRole('button', { name: '扫描请求' });
    await click('扫描请求');
    await screen.findByRole('button', { name: '关闭摄像头' });
    const parts = splitIntoParts(await service.sampleQr('add-request'), 680);
    camera.code = parts[0]!;
    expect(await screen.findByText(`已读取 1 / ${parts.length}`, { selector: '.scan-live p' })).toBeTruthy();
  });
});
