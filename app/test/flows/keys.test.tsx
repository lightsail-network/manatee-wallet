import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { decodeContractAddress, makePairingCode, parsePairingCode } from '@manatee/core';
import { WALLET_ADDRESS } from '../../src/wallet/mock/fixtures';
import { MockWalletService, type MockSetup } from '../../src/wallet/mock/MockWalletService';
import { TESTNET } from '../../src/config/networks';
import { click, createAndConfirm, heading, history, renderApp, tapPasskey, type } from '../renderApp';

const SIGNED_IN = { signedIn: true } as const;

describe('adding another device', () => {
  it('adds the new device from the existing one', async () => {
    renderApp('/settings/add-device', SIGNED_IN);
    await heading('Show this to your new device');
    expect(await screen.findByRole('img', { name: 'QR code' })).toBeTruthy();
    await click('Scan the request');
    await heading("Scan the new device's request");
    await click('Point the camera at the request on the new device');
    await heading('The request is valid');
    expect(screen.getByText('It came from the real Manatee site')).toBeTruthy();
    expect((screen.getByLabelText('Name for the new passkey') as HTMLInputElement).value).toBe('manatee#03');
    // The new device's P-256 passkey comes with its hardening key: it is added post-quantum.
    expect(screen.getByText('Post-quantum')).toBeTruthy();
    await click('Confirm with passkey');
    await tapPasskey('Confirm with manatee#01');
    await heading('manatee#03 added');
    await click('Back to settings', 'link');
    await heading('Settings');
    expect(await screen.findByText('manatee#03')).toBeTruthy();
  });

  it('refuses an add request made on the testnet site', async () => {
    renderApp('/settings/add-device', { ...SIGNED_IN, flags: { addRequestOrigin: 'testnet.manateewallet.com' } });
    await heading('Show this to your new device');
    await click('Scan the request');
    await heading("Scan the new device's request");
    await click('Point the camera at the request on the new device');
    await heading('This request cannot be added');
    expect(screen.getByText('It did not come from the real Manatee site')).toBeTruthy();
    expect(screen.getByText('The passkey was made on testnet.manateewallet.com.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
  });

  it('says so when the passkey is already in the wallet', async () => {
    renderApp('/settings/add-device', { ...SIGNED_IN, flags: { addRequestAlreadyAdded: true } });
    await heading('Show this to your new device');
    await screen.findByRole('img', { name: 'QR code' });
    await click('Scan the request');
    await heading("Scan the new device's request");
    await click('Point the camera at the request on the new device');
    await heading('This request cannot be added');
    expect(screen.getByText('This passkey is already in this wallet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
    await click('Back to settings', 'link');
    await heading('Settings');
  });

  it('shows a pairing code of spec section 14 and checks a pasted add request with core', async () => {
    const { service } = renderApp('/settings/add-device', SIGNED_IN);
    await heading('Show this to your new device');
    await screen.findByRole('img', { name: 'QR code' });
    // A new device's request, signed against the code this page shows.
    const request = await service.sampleQr('add-request');
    expect(request).toMatch(/^MANATEE-ADD-1\./);
    await click('Scan the request');
    await heading("Scan the new device's request");
    type('Paste the request', request);
    await click('Check request');
    await heading('The request is valid');
    const code = await service.createPairingCode();
    expect(code).toMatch(/^MANATEE-PAIR-1\.[A-Za-z0-9_-]+$/);
    expect(parsePairingCode(code).contractId).toEqual(decodeContractAddress(WALLET_ADDRESS));
  });

  it('refuses a pairing code for another network on the new device', async () => {
    renderApp('/join');
    await heading('Add this device to your wallet');
    const testnetCode = makePairingCode({ networkPassphrase: 'Test SDF Network ; September 2015', contractId: decodeContractAddress(WALLET_ADDRESS) }).text;
    type('Paste the pairing code', testnetCode);
    await click('Continue');
    expect((await screen.findByRole('alert')).textContent).toBe('This pairing code is for another network.');
  });

  it('says so when the pasted text is not an add request', async () => {
    renderApp('/settings/add-device', SIGNED_IN);
    await heading('Show this to your new device');
    await click('Scan the request');
    await heading("Scan the new device's request");
    type('Paste the request', 'hello');
    await click('Check request');
    expect((await screen.findByRole('alert')).textContent).toBe('This is not an add request. Copy it from your new device.');
  });

  it('joins a wallet from the new device', async () => {
    // A password manager that picks P-256 from the list: a request that fits in a QR code.
    const { service } = renderApp('/join', { flags: { mlDsaRefused: true } });
    await heading('Add this device to your wallet');
    type('Paste the pairing code', 'CBQHWL3K5YTDNVQX2MRPEJ4AG7ZSUOFCFRJUNOUYWQSOC4K4PN4L7K2M');
    await click('Continue');
    expect(await screen.findByText('This is an address, not a pairing code. Copy the code from your other device.')).toBeTruthy();
    await click('Scan instead');
    await click('Point the camera at the pairing code');
    await heading('Create a passkey on this device');
    // No choice of type: ML-DSA first, the password manager picks.
    expect(screen.queryByRole('radio')).toBeNull();
    await click('Create passkey');
    // Two ceremonies: create the passkey, then sign the add request with it. It has no name yet.
    await tapPasskey('Create your new passkey');
    await tapPasskey('Confirm with your new passkey');
    await heading('Scan this with your other device');
    expect(service.newPasskeyRequests).toEqual(['ML-DSA-87']);
    await heading('This device is added');
    expect(screen.getByText('manatee#03')).toBeTruthy();
    // P-256, added with its hardening key.
    expect(screen.getByText('Post-quantum')).toBeTruthy();
    await click('Open my wallet');
    await heading('Balance');
  });
});

describe('joining with a passkey that cannot be used', () => {
  it('says where it was saved is the problem, and does not speak of making a wallet', async () => {
    renderApp('/join', { flags: { prfAfterCreate: false } });
    await heading('Add this device to your wallet');
    await click('Point the camera at the pairing code');
    await heading('Create a passkey on this device');
    await click('Create passkey');
    await tapPasskey('Create your new passkey');
    // ML-DSA first made nothing usable: P-256 is offered first, then the problem is said.
    await screen.findByText('No post-quantum passkey was created.');
    await click('Use a standard passkey instead');
    await tapPasskey('Create your new passkey');
    await heading('This passkey cannot be used');
    expect(
      screen.getByText('The password manager where you saved it does not support what the wallet needs. Create a new passkey in another password manager.'),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Tested and working' })).toBeTruthy();
  });
});

describe('joining with an ML-DSA passkey', () => {
  it('shows the request as a series of QR codes with Copy request, and to select by hand once the clipboard refuses', async () => {
    const { service } = renderApp('/join', {}, 'en', undefined, 'testnet');
    await heading('Add this device to your wallet');
    await click('Point the camera at the pairing code');
    await heading('Create a passkey on this device');
    // The password manager makes ML-DSA-87 from the list. The other device takes its time: the request stays on screen.
    service.setSpeed(1000);
    await click('Create passkey');
    await tapPasskey('Create your new passkey');
    await tapPasskey('Confirm with your new passkey');
    // The same as for a P-256 passkey: the code, with Copy request under it.
    await heading('Scan this with your other device');
    const qr = screen.getByRole('img', { name: 'QR code' });
    expect(qr.closest('.qr-block')?.querySelector('button')?.textContent).toBe('Copy request');
    expect(screen.queryByRole('textbox')).toBeNull();
    // Its parts in turn.
    const first = qr.querySelector('path')?.getAttribute('d');
    await waitFor(() => expect(qr.querySelector('path')?.getAttribute('d')).not.toBe(first));
    expect(qr.getAttribute('viewBox')).toBe('0 0 77 77');

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } });
    await click('Copy request');
    expect(await screen.findByText('Could not copy')).toBeTruthy();
    const field = screen.getByRole('textbox', { name: 'Copy request' }) as HTMLTextAreaElement;
    expect(field.readOnly).toBe(true);
    expect(field.value.startsWith('MANATEE-ADD-1.')).toBe(true);
    expect(field.value.length).toBeGreaterThan(9_000);
  });
});

describe('adding a passkey on this device', () => {
  it('adds it after a stop at the fee account', async () => {
    renderApp('/settings/add-passkey', { ...SIGNED_IN, wallet: 'all-pq', flags: { operationStopsOnce: true } });
    await heading('Add a passkey');
    await click(/On this device/);
    await heading('Add a passkey on this device');
    // No choice of type: ML-DSA first, the password manager picks.
    expect(screen.queryByRole('radio')).toBeNull();
    type('Name', 'a name that is far too long');
    await click('Create passkey');
    expect((await screen.findByRole('alert')).textContent).toBe('That name is too long: 20 plain letters or digits at most, fewer with accents or emoji.');
    type('Name', 'laptop key');
    await click('Create passkey');
    await createAndConfirm('laptop key');
    await heading('Adding laptop key did not finish');
    await click('Try again');
    await heading('laptop key added');
  });
});

describe('the last confirmation of a passkey added on this device', () => {
  const button = () => screen.queryByRole('button', { name: 'Confirm with passkey' });

  /** To where the passkey signed in with is asked for, with every prompt and preparation counted from there. */
  async function lastStep(setup: MockSetup = {}, slow = false) {
    const view = renderApp('/settings/add-passkey?state=name', { ...SIGNED_IN, ...setup });
    await heading('Add a passkey on this device');
    type('Name', 'laptop key');
    await click('Create passkey');
    await tapPasskey('Create laptop key');
    await screen.findByRole('button', { name: /^Confirm with laptop key/ });
    const approve = vi.spyOn(view.service, 'approveAdditionalPasskey');
    // The system prompt stays up until the test answers it.
    if (slow) view.service.setSpeed(1000);
    await tapPasskey('Confirm with laptop key');
    return { ...view, approve };
  }

  it('is asked for by itself, and the button never shows', async () => {
    let shown = false;
    const watching = new MutationObserver(() => (shown ||= button() !== null));
    watching.observe(document.body, { subtree: true, childList: true });
    const { approve } = await lastStep();
    await heading('laptop key added');
    watching.disconnect();
    expect(shown).toBe(false);
    expect(approve.mock.calls).toEqual([[{ untapped: true }]]);
  });

  it('shows the checklist and the panel, with nothing to tap, while it is asked for', async () => {
    const { service } = await lastStep({}, true);
    await heading('Confirm adding laptop key');
    const line = screen.getByText(/^Add the new passkey to the wallet:/);
    expect(line.textContent).toBe('Add the new passkey to the wallet: confirm with manatee#01');
    await waitFor(() => expect(service.passkeyPrompt.state().waiting).toBe(true));
    const panel = screen.getByRole('button', { name: /^Confirm with manatee#01 ?The passkey you signed in with\.$/ });
    expect(panel.getAttribute('aria-disabled')).toBe('true');
    expect(button()).toBeNull();
  });

  it('refused without a tap: takes the button, which asks again and goes on', async () => {
    const { service, approve } = await lastStep({ flags: { untappedRefused: true } });
    await screen.findByRole('button', { name: 'Confirm with passkey' });
    expect(approve).toHaveBeenCalledTimes(1);
    await click('Confirm with passkey');
    // Dismissed after a tap: the button again.
    await screen.findByRole('button', { name: /^Confirm with manatee#01/ });
    act(() => service.passkeyPrompt.cancel());
    await click('Confirm with passkey');
    await tapPasskey('Confirm with manatee#01');
    await heading('laptop key added');
    expect(approve.mock.calls).toEqual([[{ untapped: true }], [undefined], [undefined]]);
  });

  it('dismissed: takes the button, and is not asked for by itself again', async () => {
    const { service, approve } = await lastStep({}, true);
    await waitFor(() => expect(service.passkeyPrompt.state().waiting).toBe(true));
    act(() => service.passkeyPrompt.cancel());
    // Ready once more, and still waiting for the tap.
    await waitFor(() => expect(button()?.getAttribute('aria-disabled')).not.toBe('true'));
    expect(service.passkeyPrompt.state().waiting).toBe(false);
    expect(approve).toHaveBeenCalledTimes(1);
    await click('Confirm with passkey');
    await screen.findByRole('button', { name: /^Confirm with manatee#01/ });
    expect(approve).toHaveBeenCalledTimes(2);
  });

  it('is not asked for while the fee balance is short', async () => {
    const { approve } = await lastStep({ flags: { networkFee: 60_800_000n } });
    expect(await screen.findByText('Fee balance is too low')).toBeTruthy();
    expect(button()).toBeNull();
    expect(approve).not.toHaveBeenCalled();
  });

  it('takes the button once it is prepared after a Try again', async () => {
    const { approve } = await lastStep({ flags: { preparationUnavailableOnce: true } });
    expect((await screen.findByRole('alert')).textContent).toContain('Could not reach the network.');
    expect(button()).toBeNull();
    await click('Try again');
    await screen.findByRole('button', { name: 'Confirm with passkey' });
    expect(approve).not.toHaveBeenCalled();
    await click('Confirm with passkey');
    await tapPasskey('Confirm with manatee#01');
    await heading('laptop key added');
  });

  it('takes the button after the network was lost once it was given', async () => {
    const { approve } = await lastStep({ flags: { actionNetworkOnce: true } });
    expect((await screen.findByRole('alert')).textContent).toContain('Could not reach the network.');
    await click('Try again');
    await click('Confirm with passkey');
    await tapPasskey('Confirm with manatee#01');
    await heading('laptop key added');
    expect(approve).toHaveBeenCalledTimes(2);
  });
});

describe('the type of a new passkey', () => {
  const ON_TESTNET = ['en', undefined, 'testnet'] as const;

  async function nameForm(setup: MockSetup = SIGNED_IN, existing?: MockWalletService) {
    const view = renderApp('/settings/add-passkey', setup, 'en', existing, 'testnet');
    await heading('Add a passkey');
    await click(/On this device/);
    await heading('Add a passkey on this device');
    return view;
  }

  async function addNamed(name: string): Promise<HTMLElement> {
    await createAndConfirm(name);
    await heading(`${name} added`);
    await click('Back to settings', 'link');
    await heading('Settings');
    return (await screen.findByText(name)).closest('.card') as HTMLElement;
  }

  it('asks with ML-DSA first, with no choice to make', async () => {
    const { service } = await nameForm();
    expect(screen.queryByRole('group', { name: 'Type' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use a standard passkey instead' })).toBeNull();
    type('Name', 'pq key');
    await click('Create passkey');
    const card = await addNamed('pq key');
    expect(service.newPasskeyRequests).toEqual(['ML-DSA-87']);
    expect(within(card).getByText('ML-DSA-87')).toBeTruthy();
  });

  it('adds a P-256 passkey picked from the list with post-quantum protection on', async () => {
    await nameForm({ ...SIGNED_IN, flags: { mlDsaRefused: true } });
    expect(screen.queryByText('No post-quantum passkey was created.')).toBeNull();
    type('Name', 'laptop key');
    await click('Create passkey');
    const card = await addNamed('laptop key');
    expect(within(card).getByText('P-256 + ML-DSA-87')).toBeTruthy();
    expect(within(card).getByRole('switch', { name: 'Post-quantum protection for laptop key' }).getAttribute('aria-checked')).toBe('true');
  });

  it('offers P-256 after an attempt that made nothing, and makes a hardened P-256 passkey straight away', async () => {
    const { service } = await nameForm();
    type('Name', 'laptop key');
    await click('Create passkey');
    await heading('Create the new passkey');
    await click('Cancel');
    await heading('Add a passkey on this device');
    expect(screen.getByText('No post-quantum passkey was created.')).toBeTruthy();
    // Nothing more is asked for without a tap.
    expect(service.newPasskeyRequests).toEqual(['ML-DSA-87']);
    await click('Use a standard passkey instead');
    const card = await addNamed('laptop key');
    expect(service.newPasskeyRequests).toEqual(['ML-DSA-87', 'P-256']);
    expect(within(card).getByText('P-256 + ML-DSA-87')).toBeTruthy();
  });

  it('tries ML-DSA first again after an attempt that made nothing', async () => {
    const { service } = await nameForm();
    type('Name', 'pq key');
    await click('Create passkey');
    await heading('Create the new passkey');
    await click('Cancel');
    await screen.findByText('No post-quantum passkey was created.');
    await click('Try again');
    const card = await addNamed('pq key');
    expect(service.newPasskeyRequests).toEqual(['ML-DSA-87', 'ML-DSA-87']);
    expect(within(card).getByText('ML-DSA-87')).toBeTruthy();
  });

  it('asks for P-256 alone on a network without ML-DSA passkeys, and adds it hardened', async () => {
    const service = new MockWalletService({ speed: 0, setup: SIGNED_IN, network: { ...TESTNET, contracts: { ...TESTNET.contracts, mlDsaPasskeyVerifier: null, keyRegistry: null } } });
    await nameForm(SIGNED_IN, service);
    type('Name', 'laptop key');
    await click('Create passkey');
    const card = await addNamed('laptop key');
    expect(service.newPasskeyRequests).toEqual(['P-256']);
    expect(within(card).getByText('P-256 + ML-DSA-87')).toBeTruthy();
  });

  it('offers P-256 when joining after an attempt that made nothing, and makes a request for a QR code', async () => {
    const { service } = renderApp('/join', {}, ...ON_TESTNET);
    await heading('Add this device to your wallet');
    await click('Point the camera at the pairing code');
    await heading('Create a passkey on this device');
    await click('Create passkey');
    // The password manager dismisses the request.
    await screen.findByRole('button', { name: /Create your new passkey/ });
    act(() => service.passkeyPrompt.cancel());
    await screen.findByText('No post-quantum passkey was created.');
    await click('Use a standard passkey instead');
    await tapPasskey('Create your new passkey');
    await tapPasskey('Confirm with your new passkey');
    // A P-256 request: small enough for a QR code.
    await heading('Scan this with your other device');
    expect(service.newPasskeyRequests).toEqual(['ML-DSA-87', 'P-256']);
  });
});

describe('an operation that stopped', () => {
  async function addUntilStopped(flags: Record<string, boolean>) {
    renderApp('/settings/add-passkey', { ...SIGNED_IN, flags: { operationStopsOnce: true, ...flags } });
    await heading('Add a passkey');
    await click(/On this device/);
    type('Name', 'laptop key');
    await click('Create passkey');
    await createAndConfirm('laptop key');
    await heading('Adding laptop key did not finish');
  }

  it('shows the network problem when trying again cannot be prepared, and its Try again prepares it', async () => {
    await addUntilStopped({ retryUnavailableOnce: true });
    expect(await screen.findByText('Could not reach the network.')).toBeTruthy();
    await click('Try again');
    await click('Try again');
    await heading('laptop key added');
  });

  it('says so instead of offering Try again when a step was refused for good', async () => {
    renderApp('/settings/add-passkey', { ...SIGNED_IN, flags: { operationRefusedOnce: true } });
    await heading('Add a passkey');
    await click(/On this device/);
    type('Name', 'laptop key');
    await click('Create passkey');
    await createAndConfirm('laptop key');
    expect((await screen.findByRole('alert')).textContent).toBe('This change cannot finish. Start it again from settings.');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('post-quantum protection', () => {
  it('stops after step 1 and goes back to how it was', async () => {
    renderApp('/settings', SIGNED_IN);
    await heading('Settings');
    fireEvent.click(await screen.findByRole('switch', { name: 'Post-quantum protection for manatee#01' }));
    await heading('Turn on post-quantum protection for manatee#01');
    await click('Start step 1');
    await heading('Add the protected version of manatee#01');
    await tapPasskey();
    await heading('One more confirmation');
    expect(screen.getByText('manatee#01 is still')).toBeTruthy();
    await click('Stop and go back to how it was');
    await heading('Go back to how it was');
    await tapPasskey();
    await heading('Back to how it was');
    await click('Back to settings', 'link');
    await heading('Settings');
    const toggle = await screen.findByRole('switch', { name: 'Post-quantum protection for manatee#01' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('picks a switch stopped after step 1 up again from settings, at step 2', async () => {
    renderApp('/settings', SIGNED_IN);
    await heading('Settings');
    fireEvent.click(await screen.findByRole('switch', { name: 'Post-quantum protection for manatee#01' }));
    await click('Start step 1');
    await tapPasskey();
    await heading('One more confirmation');
    act(() => history.back());
    await heading('Settings');
    fireEvent.click(await screen.findByRole('switch', { name: 'Post-quantum protection for manatee#01' }));
    await heading('One more confirmation');
  });

  it('turns it on with two confirmations', async () => {
    renderApp('/settings/protection/pk-1?turn=on', SIGNED_IN);
    await heading('Turn on post-quantum protection for manatee#01');
    await click('Start step 1');
    await tapPasskey();
    await heading('One more confirmation');
    await click('Start step 2');
    await heading('Remove the old version of manatee#01');
    await tapPasskey();
    await heading('Post-quantum protection is on');
    expect(screen.getByText('Your wallet is now Post-quantum.')).toBeTruthy();
    await click('Back to settings', 'link');
    await heading('Settings');
    const overall = (await screen.findByText('Overall protection')).parentElement;
    expect(within(overall as HTMLElement).getByText('Post-quantum')).toBeTruthy();
  });

  it('stops at step 1 when the passkey does not match, changing nothing', async () => {
    renderApp('/settings/protection/pk-1?turn=on', { ...SIGNED_IN, flags: { protectionMismatchOnce: true } });
    await heading('Turn on post-quantum protection for manatee#01');
    await click('Start step 1');
    await tapPasskey();
    await heading('Step 1 stopped');
  });

  it('turns it off: Standard already after step 1', async () => {
    renderApp('/settings/protection/pk-2?turn=off', SIGNED_IN);
    await heading('Turn off post-quantum protection for manatee#02');
    await click('Start step 1');
    await tapPasskey();
    await heading('One more confirmation');
    expect(screen.getByText('manatee#02 is already')).toBeTruthy();
    await click('Start step 2');
    await tapPasskey();
    await heading('Post-quantum protection is off');
    expect(screen.getByText('Your wallet stays Standard.')).toBeTruthy();
  });
});

describe('the recovery code page', () => {
  it('opens from Settings, links to the recovery tool, and leads into Replace and back', async () => {
    renderApp('/settings', SIGNED_IN);
    await heading('Settings');
    await click('Recovery code', 'link');
    await heading('Recovery code');
    expect(await screen.findByText('Works for this wallet')).toBeTruthy();
    expect(screen.getByText('Active', { selector: '.tag' })).toBeTruthy();
    expect(screen.getByText('Move your assets').tagName).toBe('B');
    expect(screen.getByText('Add a passkey').tagName).toBe('B');
    const tool = screen.getByRole('link', { name: 'recovery.manateewallet.com' });
    expect(tool.getAttribute('href')).toBe('https://recovery.manateewallet.com');
    expect(tool.getAttribute('target')).toBe('_blank');
    expect(tool.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByRole('button', { name: 'Print a blank card' })).toBeTruthy();

    await click('Replace recovery code', 'link');
    await heading('Replace your recovery code');
    await click('Recovery code', 'link');
    await heading('Recovery code');
    await click('Settings', 'link');
    await heading('Settings');
  });

  it('shows a replacement that did not finish, and finishes it from there', async () => {
    renderApp('/settings/recovery-code', { ...SIGNED_IN, flags: { operationStopsOnce: true } });
    await heading('Recovery code');
    await click('Replace recovery code', 'link');
    await click('Show new recovery code');
    const words = within(await screen.findByRole('list', { name: 'Your 24-word recovery code' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent ?? '');
    await click('I have saved it');
    type('Word 4', words[3] ?? '');
    type('Word 11', words[10] ?? '');
    type('Word 19', words[18] ?? '');
    await click('Check words');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Replacing the recovery code did not finish');

    await click('Recovery code', 'link');
    await heading('Recovery code');
    expect(await screen.findByText('Replacing did not finish')).toBeTruthy();
    expect(screen.getByText('Not finished', { selector: '.tag' })).toBeTruthy();
    expect(screen.queryByText('Active')).toBeNull();
    await click('Finish replacing', 'link');
    await heading('Replacing the recovery code did not finish');
    await click('Try again');
    await heading('New recovery code is active');
  });

  it('says so when the account has no recovery code rule, and offers no replacement', async () => {
    renderApp('/settings/recovery-code', { ...SIGNED_IN, noRecoveryRule: true });
    await heading('Recovery code');
    expect(await screen.findByText('Not on this wallet')).toBeTruthy();
    expect(screen.getByText('Not set', { selector: '.tag' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Replace recovery code' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'recovery.manateewallet.com' })).toBeNull();
  });

  it('offers Try again when the network cannot be reached', async () => {
    const { service } = renderApp('/settings/recovery-code', { ...SIGNED_IN, flags: { networkDown: true } });
    await heading('Recovery code');
    await screen.findByRole('alert');
    service.setNetworkDown(false);
    await click('Try again');
    expect(await screen.findByText('Works for this wallet')).toBeTruthy();
  });
});

describe('replacing the recovery code', () => {
  it('lets the new words go when the screen is left before they are used', async () => {
    const { service, unmount } = renderApp('/settings/recovery-code/replace', SIGNED_IN);
    const forget = vi.spyOn(service, 'forgetNewRecoveryCode');
    await heading('Replace your recovery code');
    await click('Show new recovery code');
    await heading('Write these 24 words down');
    expect(forget).not.toHaveBeenCalled();
    unmount();
    expect(forget).toHaveBeenCalled();
  });

  it('replaces it after a stop at the fee account', async () => {
    renderApp('/settings/recovery-code/replace', { ...SIGNED_IN, flags: { operationStopsOnce: true } });
    await heading('Replace your recovery code');
    await click('Show new recovery code');
    await heading('Write these 24 words down');
    const words = within(screen.getByRole('list', { name: 'Your 24-word recovery code' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent ?? '');
    await click('I have saved it');
    await heading('Type three words back');
    type('Word 4', 'wrong');
    type('Word 11', 'also wrong');
    type('Word 19', words[18] ?? '');
    await click('Check words');
    expect((await screen.findByRole('alert')).textContent).toBe('Words 4 and 11 do not match. Check your paper, or show the words again.');
    type('Word 4', words[3] ?? '');
    type('Word 11', words[10] ?? '');
    await click('Check words');
    await heading('Switch to the new recovery code');
    expect(screen.getByText('Stops working')).toBeTruthy();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Replacing the recovery code did not finish');
    await click('Try again');
    await heading('New recovery code is active');
    expect(screen.getByText('The old code no longer works')).toBeTruthy();
  });
});

describe('settings sheets', () => {
  it('shows the new name of the passkey in use on home after renaming it', async () => {
    renderApp('/settings', SIGNED_IN);
    await heading('Settings');
    fireEvent.click((await screen.findAllByRole('button', { name: 'Rename' }))[0] as HTMLElement);
    type('Name', 'phone');
    await click('Save name');
    await tapPasskey();
    await screen.findByText('Name saved. phone is now visible on the network.');
    await click('Home', 'link');
    await heading('Balance');
    expect(await screen.findByText('phone')).toBeTruthy();
  });

  it('renames, refuses to remove the passkey in use, and removes another after a stop', async () => {
    renderApp('/settings', { ...SIGNED_IN, flags: { operationStopsOnce: true } });
    await heading('Settings');
    await screen.findByText('manatee#02');

    fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[0] as HTMLElement);
    await screen.findByRole('dialog', { name: 'Rename manatee#01' });
    type('Name', 'phone');
    await click('Save name');
    await tapPasskey();
    expect(await screen.findByText('Name saved. phone is now visible on the network.')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0] as HTMLElement);
    await screen.findByRole('dialog', { name: 'phone cannot remove itself' });
    await click('OK');

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[1] as HTMLElement);
    await screen.findByRole('dialog', { name: 'Remove manatee#02?' });
    await click('Remove passkey');
    await tapPasskey();
    await screen.findByRole('dialog', { name: 'Removing manatee#02 did not finish' });
    await click('Try again');
    expect(await screen.findByText('manatee#02 removed. It can no longer open this wallet.')).toBeTruthy();
    expect(screen.queryByText('manatee#02')).toBeNull();
  });

  it('shows only the problem when a removal is refused before the passkey, and its Try again prepares it', async () => {
    renderApp('/settings', { ...SIGNED_IN, flags: { preparationRefusedOnce: true } });
    await heading('Settings');
    await screen.findByText('manatee#02');
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[1] as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: 'Remove manatee#02?' });
    expect((await within(dialog).findByRole('alert')).textContent).toBe('The network refused it.');
    expect(within(dialog).getAllByRole('heading')).toHaveLength(1);
    expect(within(dialog).getAllByRole('button').map((b) => b.textContent)).toEqual(['Try again']);
    await click('Try again');
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Remove passkey' }).hasAttribute('aria-disabled')).toBe(false);
  });
});

describe('passkey algorithms in settings', () => {
  it('labels each passkey with its algorithm; a native ML-DSA one is post-quantum with no switch', async () => {
    renderApp('/settings', { ...SIGNED_IN, wallet: 'with-ml-dsa' });
    await heading('Settings');
    const card = (name: string) => (screen.getByText(name).closest('.card') as HTMLElement | null) ?? document.body;
    await screen.findByText('manatee#03');
    expect(within(card('manatee#01')).getByText('P-256')).toBeTruthy();
    expect(within(card('manatee#02')).getByText('P-256 + ML-DSA-87')).toBeTruthy();
    const native = card('manatee#03');
    expect(within(native).getByText('ML-DSA-87')).toBeTruthy();
    expect(within(native).getByText('Post-quantum', { selector: '.tag' })).toBeTruthy();
    expect(within(native).queryByRole('switch')).toBeNull();
    fireEvent.click(within(native).getByRole('button', { name: 'About post-quantum protection' }));
    expect(within(native).getByText('This passkey signs with ML-DSA itself.').closest('[hidden]')).toBeNull();
    // The P-256 passkeys keep their switch and the hardening text.
    expect(within(card('manatee#01')).getByRole('switch')).toBeTruthy();
    expect(within(card('manatee#01')).getByText(/Every transaction also needs a post-quantum signature/, { selector: 'p' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Wallet' })).getByRole('link', { name: 'Recovery code' }).getAttribute('href')).toBe('/settings/recovery-code');
  });
});
