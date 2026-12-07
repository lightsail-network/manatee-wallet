import { describe, expect, it } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { click, heading, renderApp } from '../renderApp';

const overlay = () => screen.findByRole('dialog', { name: 'Point the camera at the QR code' });
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

describe('the camera on steps whose main action is scanning', () => {
  it('opens by itself on joining, once: not again after a cancel, and a tap still scans', async () => {
    const { scanner } = renderApp('/join');
    await heading('Add this device to your wallet');
    fireEvent.click(within(await overlay()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await settle();
    expect(scanner.started).toEqual([{ purpose: 'pairing-code', auto: true }]);
    // Typing still works, and so does the tap on the scanner box.
    expect(screen.getByLabelText('Paste the pairing code')).toBeTruthy();
    await click('Point the camera at the pairing code');
    await heading('Create a passkey on this device');
    expect(scanner.started).toEqual([
      { purpose: 'pairing-code', auto: true },
      { purpose: 'pairing-code', auto: false },
    ]);
  });

  it('opens by itself on the request step of adding another device, and closes when the step is left', async () => {
    const { scanner } = renderApp('/settings/add-device', { signedIn: true });
    await heading('Show this to your new device');
    expect(scanner.started).toEqual([]);
    await click('Scan the request');
    await heading("Scan the new device's request");
    fireEvent.click(within(await overlay()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await settle();
    expect(scanner.started).toEqual([{ purpose: 'add-request', auto: true }]);

    // A new entry into the step starts it again; leaving the step stops it.
    await click('Show the pairing code again');
    await heading('Show this to your new device');
    await click('Scan the request');
    await overlay();
    expect(scanner.started).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Show the pairing code again' }));
    await heading('Show this to your new device');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(scanner.session()).toBeNull();
  });
});
