// The outcomes the real wallet can meet that the screens had no words for:
// a refused transaction, a network failure around a passkey action, a
// password manager that already holds a passkey for the wallet, a passkey
// whose fee key does not sign for the fee account, and a preparation that
// cannot reach the network.

import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { SAMPLE_ACCOUNT } from '../../src/wallet/mock/fixtures';
import { xlm as xlmOf } from '../../src/lib/amount';
import { agreeToTerms, click, heading, renderApp, tapPasskey, type } from '../renderApp';

const SIGNED_IN = { signedIn: true } as const;
const PROBLEM = 'Could not reach the network.';

async function review(amount: string) {
  await heading('Send XLM');
  await screen.findByText('1,284.50 XLM');
  type('To', SAMPLE_ACCOUNT);
  type('Amount', amount);
  await click('Review');
  await heading('You are sending');
}

describe('outcomes without a passkey prompt to blame', () => {
  it('shows a send the network refused as not sent, without Try again', async () => {
    renderApp('/send', { ...SIGNED_IN, flags: { submissionRefusedOnce: true } });
    await review('40');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Not sent');
    expect(screen.getByText('The network refused it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('offers Try again when the network goes away after the passkey, and the send then goes', async () => {
    renderApp('/send', { ...SIGNED_IN, flags: { actionNetworkOnce: true } });
    await review('40');
    await click('Confirm with passkey');
    await tapPasskey();
    expect((await screen.findByRole('alert')).textContent).toBe(PROBLEM);
    await click('Try again');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');
  });

  it('waits on a preparation that cannot reach the network, and goes on after Try again', async () => {
    renderApp('/send', { ...SIGNED_IN, flags: { preparationUnavailableOnce: true } });
    await review('40');
    expect((await screen.findByRole('alert')).textContent).toBe(PROBLEM);
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
    await click('Try again');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');
  });

  it('never says the passkey was not created when only its check lost the network', async () => {
    renderApp('/create', { flags: { actionNetworkOnce: true } });
    await heading('Create your passkey');
    agreeToTerms();
    await click('Create passkey');
    await tapPasskey();
    await heading('Confirm once more');
    await tapPasskey();
    expect((await screen.findByRole('alert')).textContent).toBe(PROBLEM);
    expect(screen.queryByText('The passkey was not created')).toBeNull();
    await click('Try again');
    await tapPasskey();
    await heading('Save your recovery code');
  });

  it('says when the password manager already has a passkey for this wallet', async () => {
    renderApp('/settings/add-passkey', { ...SIGNED_IN, flags: { newPasskeyExistsOnce: true } });
    await heading('Add a passkey');
    await click(/On this device/);
    type('Name', 'laptop key');
    await click('Create passkey');
    await tapPasskey();
    expect((await screen.findByRole('alert')).textContent).toBe('This password manager already has a passkey for this wallet.');
  });

  it('asks to sign in with another passkey first when this one cannot pay fees yet', async () => {
    renderApp('/signin', { flags: { signIn: 'fee-key-missing' } });
    await click('Sign in with a passkey');
    await tapPasskey();
    await heading('Sign in once with another passkey of this wallet first.');
    await click('Try another passkey');
    await tapPasskey();
    await heading('Balance');
  });

  it('offers the top-up first when the fee account cannot pay for the send', async () => {
    renderApp('/send', { ...SIGNED_IN, flags: { preparationFeeShortOnce: true } });
    await review('40');
    expect(await screen.findByText('Fee balance is low')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
    await click('Top up fee balance', 'link');
    await heading('Top up fee balance');
  });
});

describe('a top-up the wallet cannot cover', () => {
  it('shows the empty-fee line with the amount to send to the fee account, and no confirm button', async () => {
    renderApp('/top-up', { signedIn: true, fee: 'low', flags: { feeNeedsOutsideXlm: true } });
    await heading('Top up fee balance');
    expect(await screen.findByText('Send 2.00 XLM or more to your Relay account from an exchange or another wallet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
    await click('Show Relay account', 'link');
  });
});

describe('activation that needs the person for setup', () => {
  it('waits for "Set up wallet" when setup needs the passkey, and asks for it there', async () => {
    renderApp('/create/activate', { creation: { stage: 'activate', received: xlmOf(25) }, flags: { setupNeedsPasskey: true } });
    await heading('Your XLM has arrived');
    await click('Set up wallet');
    await tapPasskey();
    await heading('Your wallet is set up');
  });
});

describe('settings', () => {
  it('explains overall and post-quantum protection behind their info buttons, and names the RPC server', async () => {
    renderApp('/settings', SIGNED_IN);
    await heading('Settings');
    expect(screen.queryByText('The weakest passkey decides.')).toBeNull();
    expect(screen.queryByText('Set')).toBeNull();
    const overall = await screen.findByRole('button', { name: 'About overall protection' });
    const text = 'Any one of your passkeys can move your funds, so your wallet is only as strong as its weakest passkey.';
    expect(screen.getByText(text).closest('[hidden]')).toBeTruthy();
    await click('About overall protection');
    expect(overall.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(text).closest('[hidden]')).toBeNull();
    const pq = screen.getAllByRole('button', { name: 'About post-quantum protection' })[0];
    if (!pq) throw new Error('no post-quantum info button');
    pq.click();
    // One explanation at a time.
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByText(text).closest('[hidden]')).toBeTruthy();
    expect(screen.getAllByText(/Every transaction also needs a post-quantum signature/).some((p) => !p.closest('[hidden]'))).toBe(true);
    expect(screen.getByText('RPC server')).toBeTruthy();
  });

  it('shows the build and the Terms of Use under About', async () => {
    renderApp('/settings', SIGNED_IN);
    await heading('Settings');
    await click('About');
    const about = within(await screen.findByRole('dialog', { name: 'About' }));
    expect(about.getByText('Build').nextElementSibling?.textContent).toBe('Local');
    const terms = about.getByRole('link', { name: 'Terms of Use' });
    expect(terms.getAttribute('href')).toBe('https://manateewallet.com/terms');
    expect(terms.getAttribute('target')).toBe('_blank');
    expect(terms.getAttribute('rel')).toBe('noopener noreferrer');
    await click('OK');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('top-up edge cases', () => {
  it('says the fee balance needs nothing when it is full, with no confirm button', async () => {
    renderApp('/top-up', SIGNED_IN);
    expect(await screen.findByText('Your fee balance needs no top-up.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
    expect(screen.queryByText('Move from your wallet')).toBeNull();
  });

  it('asks for XLM sent to the fee account when it cannot pay for the top-up itself', async () => {
    renderApp('/top-up', { ...SIGNED_IN, fee: 'empty' });
    expect(await screen.findByText('Fee balance is empty')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
  });
});
