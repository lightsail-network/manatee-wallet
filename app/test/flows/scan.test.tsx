import { describe, expect, it } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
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
