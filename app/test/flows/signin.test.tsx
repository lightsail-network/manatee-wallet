import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { click, heading, renderApp, tapPasskey, type } from '../renderApp';

async function signIn() {
  await heading('Sign in with your passkey');
  await click('Sign in with a passkey');
  await tapPasskey();
}

describe('signing in', () => {
  it('opens the wallet', async () => {
    renderApp('/signin');
    await signIn();
    // Straight to the wallet: no screen in between.
    await heading('Balance');
  });

  it('names the tab with the brand alone on the welcome screen, and page – brand elsewhere', async () => {
    const first = renderApp('/welcome');
    await heading('A Stellar wallet you open with a passkey');
    expect(document.title).toBe('Manatee Wallet');
    first.unmount();
    renderApp('/welcome', {}, 'zhHans');
    await screen.findByRole('heading', { level: 1 });
    expect(document.title).toBe('Manatee Wallet');
  });

  it('names other screens page – brand', async () => {
    renderApp('/signin');
    await heading('Sign in with your passkey');
    expect(document.title).toBe('Sign in with your passkey – Manatee Wallet');
  });

  it('signs in from the welcome screen inside the tap, straight to the wallet', async () => {
    renderApp('/welcome');
    await click('Sign in with a passkey');
    expect(screen.getByRole('heading', { name: 'A Stellar wallet you open with a passkey' })).toBeTruthy();
    await tapPasskey();
    await heading('Balance');
  });

  it('shows what else a sign-in from the welcome screen found on the sign-in screen', async () => {
    renderApp('/welcome', { flags: { signIn: 'no-wallet' } });
    await click('Sign in with a passkey');
    await tapPasskey();
    await heading('This passkey has no wallet');
    await click('Try another passkey');
    await tapPasskey();
    await heading('Balance');
  });

  it('stays on the welcome screen when the passkey prompt is cancelled', async () => {
    renderApp('/welcome');
    await click('Sign in with a passkey');
    await click('Cancel');
    expect(await screen.findByRole('button', { name: 'Sign in with a passkey' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'A Stellar wallet you open with a passkey' })).toBeTruthy();
  });

  it('finishes an interrupted fee account change from the welcome screen', async () => {
    renderApp('/welcome', { flags: { signIn: 'finishing' } });
    await click('Sign in with a passkey');
    await tapPasskey();
    await heading('Balance');
  });

  it('finishes an interrupted fee account change on the way in', async () => {
    renderApp('/signin', { flags: { signIn: 'finishing' } });
    await signIn();
    await heading('Balance');
  });

  it('goes back to the start when cancelled', async () => {
    renderApp('/signin');
    await heading('Sign in with your passkey');
    await click('Sign in with a passkey');
    await screen.findByRole('button', { name: /Confirm with your passkey/ });
    await click('Cancel');
    expect(await screen.findByRole('button', { name: 'Sign in with a passkey' })).toBeTruthy();
  });

  it('explains a passkey with no wallet, then lets another one in', async () => {
    renderApp('/signin', { flags: { signIn: 'no-wallet' } });
    await signIn();
    await heading('This passkey has no wallet');
    await click('Try another passkey');
    await tapPasskey();
    await heading('Balance');
  });

  it('warns about a removed passkey', async () => {
    renderApp('/signin', { flags: { signIn: 'removed' } });
    await signIn();
    await heading('This passkey was removed from its wallet');
    expect(screen.getByText('If you did not remove it, sign in with another passkey and check your passkeys.')).toBeTruthy();
  });

  it('stops on a browser or password manager without PRF', async () => {
    renderApp('/signin', { flags: { signIn: 'unsupported' } });
    await signIn();
    await heading('The wallet cannot open here');
    expect(screen.getByText('This browser or password manager cannot give the wallet what it needs. Your assets are not affected.')).toBeTruthy();
  });

  it('shows a wallet started on another device from the welcome screen too, with its amounts', async () => {
    renderApp('/welcome', { flags: { signIn: 'other-device' } });
    await click('Sign in with a passkey');
    await tapPasskey();
    await heading('Finish setup on the device where you started');
    expect(screen.getByText('12.00 XLM')).toBeTruthy();
  });

  it('moves the XLM out of a setup started on another device', async () => {
    renderApp('/signin', { flags: { signIn: 'other-device' } });
    await signIn();
    await heading('Finish setup on the device where you started');
    expect(screen.getByText('12.00 XLM')).toBeTruthy();
    await click('Move XLM out');
    await screen.findByRole('dialog', { name: 'Move XLM out' });
    expect(screen.getByText('The Relay account must keep 1 XLM, so 11.00 of the 12.00 XLM will be sent.')).toBeTruthy();
    type('Send to', 'CBQHWL3K5YTDNVQX2MRPEJ4AG7ZSUOFCFRJUNOUYWQSOC4K4PN4L7K2M');
    await click('Send 11.00\u00a0XLM');
    expect((await screen.findByRole('alert')).textContent).toBe('Enter an address that starts with G. Not an exchange deposit address.');
    type('Send to', 'GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM');
    await click('Send 11.00\u00a0XLM');
    await heading('A Stellar wallet you open with a passkey');
  });
});
