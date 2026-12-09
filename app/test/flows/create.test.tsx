import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { checkRecoveryCode } from '@manatee/core';
import { xlm } from '../../src/lib/amount';
import { FIRST_RECOVERY_CODE, NEW_RECOVERY_CODE } from '../../src/wallet/mock/fixtures';
import { click, heading, renderApp, tapPasskey, type } from '../renderApp';

const TESTED = ['iPhone, Mac: Safari or Chrome, with iCloud Keychain or 1Password', 'Android: Chrome, with Google Password Manager', 'Windows, Linux: Chrome, with Google Password Manager', 'Security key: YubiKey 5 series, with Chrome or Firefox, on all of the above'];

describe('creating a wallet', () => {
  it('shows real BIP-39 recovery codes', () => {
    expect(checkRecoveryCode(FIRST_RECOVERY_CODE.join(' ')).valid).toBe(true);
    expect(checkRecoveryCode(NEW_RECOVERY_CODE.join(' ')).valid).toBe(true);
    expect(FIRST_RECOVERY_CODE).toHaveLength(24);
  });

  it('goes from welcome to a ready wallet, through a stopped setup', async () => {
    renderApp('/welcome', { flags: { setupStopsOnce: true } });

    await heading('A Stellar wallet you open with a passkey');
    await click('Create a wallet', 'link');

    await heading('Create your passkey');
    await click('Create passkey');
    await tapPasskey();
    await heading('Confirm once more');
    await tapPasskey();

    // The recovery code: covered, and no way on until it is shown.
    await heading('Save your recovery code');
    const saved = screen.getByRole('button', { name: 'I have saved it' });
    expect(saved.getAttribute('aria-disabled')).toBe('true');
    await click('Show the 24 words');
    await screen.findByText(FIRST_RECOVERY_CODE[0] ?? '');
    const words = within(screen.getByRole('list', { name: 'Your 24-word recovery code' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent ?? '');
    expect(words).toHaveLength(24);
    await click('I have saved it');

    // Typed back: a wrong word first.
    await heading('Check your recovery code');
    type('Word 3', words[2] ?? '');
    type('Word 11', 'pillow');
    type('Word 19', words[18] ?? '');
    await click('Check words');
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Word 11 does not match your recovery code. Count along your copy again to find word 11.');
    expect(screen.getByLabelText('Word 11').getAttribute('aria-invalid')).toBe('true');
    type('Word 11', words[10] ?? '');
    await click('Check words');

    // Activation: the mock's XLM arrives after a few polls.
    await heading('Activate your wallet');
    expect(screen.getByText('Send at least')).toBeTruthy();
    await heading('Your XLM has arrived');
    expect(screen.getByText('≈ 22.00 XLM')).toBeTruthy();
    expect(screen.getByText('25.00 XLM arrived')).toBeTruthy();
    expect(screen.getByText('The rest stays in your fee account for network fees.')).toBeTruthy();
    // Setup starts by itself; it stops at the fee account once, and trying again finishes it.
    expect(screen.queryByRole('button', { name: 'Set up wallet' })).toBeNull();
    expect((await screen.findByRole('alert')).textContent).toBe('Setup stopped before it finishedYour XLM is safe. Try again to continue.');
    await click('Try again');

    await heading('Your wallet is ready');
    expect(await screen.findByText('22.00 XLM is in your wallet.')).toBeTruthy();
    expect(screen.getByText('1.50 XLM')).toBeTruthy();
    await click('Open my wallet', 'link');
    await heading('Balance');
    expect(await screen.findByText('22.00')).toBeTruthy();
  });

  it('takes only the three asked words: there is no pasting the whole code', async () => {
    renderApp('/create/verify', { creation: { stage: 'recovery-code' } });
    await heading('Check your recovery code');
    expect(screen.queryByRole('button', { name: 'Paste the whole code' })).toBeNull();
    expect(screen.queryByLabelText('Recovery code')).toBeNull();
    expect(await screen.findAllByRole('textbox')).toHaveLength(3);
  });

  it('shows no word of the code before Show is tapped', async () => {
    renderApp('/create/recovery-code', { creation: { stage: 'recovery-code' } });
    await heading('Save your recovery code');
    const list = screen.getByRole('list', { hidden: true });
    expect(FIRST_RECOVERY_CODE.some((w) => list.textContent?.includes(w))).toBe(false);
    await click('Show the 24 words');
    expect(await screen.findByText(FIRST_RECOVERY_CODE[0] ?? '')).toBeTruthy();
  });

  it('asks for one more passkey confirmation when the check expired, never for the recovery code', async () => {
    renderApp('/create/setting-up', { creation: { stage: 'setup', received: xlm(25) }, flags: { setupNeedsPasskey: true } });
    await heading('Setting up your wallet');
    await tapPasskey();
    await heading('Your wallet is set up');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('continues an unfinished setup from the welcome screen', async () => {
    renderApp('/welcome', { creation: { stage: 'resume', received: xlm(3) } });
    await heading('A Stellar wallet you open with a passkey');
    expect(await screen.findByText('A wallet on this device is waiting to be activated')).toBeTruthy();
    // The passkey is asked for on this screen, inside the tap.
    await click('Continue setup');
    expect(screen.getByRole('heading', { name: 'A Stellar wallet you open with a passkey' })).toBeTruthy();
    await tapPasskey();
    await heading('Your wallet is not activated yet');
    expect(screen.getByText('3.00 XLM')).toBeTruthy();
    await click('Continue activation');
    await heading('Activate your wallet');
  });

  it('stops on an unsupported browser, before and after creating', async () => {
    const first = renderApp('/create', { flags: { environmentSupported: false } });
    await heading('This browser is not supported');
    expect(screen.getByText('Manatee Wallet cannot create or open a wallet here.')).toBeTruthy();
    // Device, browser and password manager, and only the tested ones.
    expect(screen.getByRole('heading', { name: 'Tested and working' })).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(TESTED);
    first.unmount();

    renderApp('/create', { flags: { prfAfterCreate: false } });
    await heading('Create your passkey');
    await click('Create passkey');
    await tapPasskey();
    await heading('Confirm once more');
    await tapPasskey();
    // The browser is fine: where the passkey was saved is not.
    await heading('This passkey cannot be used');
    expect(
      screen.getByText('Where it was saved cannot give the wallet what it needs, so no wallet was made. Create it again and save it in another password manager.'),
    ).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(TESTED);
    expect(screen.queryByText(/browser/i)).toBeNull();
  });

  it('shows the cancelled state when the passkey is not created', async () => {
    renderApp('/create', { flags: { createPasskeyCancelledOnce: true } });
    await heading('Create your passkey');
    await click('Create passkey');
    await tapPasskey();
    await heading('The passkey was not created');
    // The app's own Cancel goes back to the start instead.
    await click('Create passkey');
    await heading('Create your passkey');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('button', { name: 'Create passkey' })).toBeTruthy();
  });

  it('sends people without a wallet to the welcome screen', async () => {
    renderApp('/home');
    await heading('A Stellar wallet you open with a passkey');
  });
});

describe('setup that loses the network at its end', () => {
  it('stops with Try again instead of running forever, and finishes on Try again', async () => {
    renderApp('/create/setting-up', { creation: { stage: 'setup', received: xlm(25) }, flags: { setupNetworkDownOnce: true } });
    await heading('Setup stopped before it finished');
    await click('Try again');
    await heading('Your wallet is set up');
  });
});
