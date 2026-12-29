// The outcomes the real wallet can meet that the screens had no words for:
// a refused transaction, a network failure around a passkey action, a
// password manager that already holds a passkey for the wallet, a passkey
// whose fee key does not sign for the fee account, and a preparation that
// cannot reach the network.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import development from '../../../DEVELOPMENT.md?raw';
import { VERIFY_BUILD_URL } from '../../src/app/paths';
import { SAMPLE_ACCOUNT } from '../../src/wallet/mock/fixtures';
import { xlm as xlmOf } from '../../src/lib/amount';
import type { TopUpState } from '../../src/app/paths';
import { agreeToTerms, click, heading, history, renderApp, tapPasskey, type } from '../renderApp';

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
    await tapPasskey('Create laptop key');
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
    renderApp('/send', { ...SIGNED_IN, flags: { networkFee: 60_800_000n } });
    await review('40');
    expect(await screen.findByText('Fee balance is too low')).toBeTruthy();
    expect(screen.getByText('about 6.08 XLM')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Cancel' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
    await click('Top up fee balance', 'link');
    await heading('Top up fee balance');
    await click('Confirm with passkey');
    await tapPasskey();
    await click('Back to the send', 'link');
    // Worked out again: the wallet has less XLM since.
    expect(await screen.findByText('1,238.40 XLM')).toBeTruthy();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');
  });

  it('goes back to the form when what is left after the top-up is too little for the send', async () => {
    renderApp('/send', { ...SIGNED_IN, flags: { networkFee: 60_800_000n } });
    await review('1284');
    await click('Top up fee balance', 'link');
    await click('Confirm with passkey');
    await tapPasskey();
    await click('Back to the send', 'link');
    await heading('Send XLM');
  });

  it('says the fee too where no row shows it, and goes back there after the top-up', async () => {
    renderApp('/settings/protection/pk-1?turn=on', { ...SIGNED_IN, flags: { networkFee: 60_800_000n } });
    const notice = (await screen.findByText('Fee balance is too low')).closest('.notice');
    expect(notice?.textContent).toBe('Fee balance is too lowThe network fee is about 6.08 XLM. It has 2.00 XLM.');
    expect(screen.queryByRole('link', { name: 'Cancel' })).toBeNull();
    await click('Top up fee balance', 'link');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Fee balance topped up');
    expect(screen.getByRole('link', { name: 'Back' }).getAttribute('href')).toBe('/settings/protection/pk-1?turn=on');
  });
});

/** The top-up opened from a send found short for this fee, with 2 XLM in the fee balance. */
async function forSend(fee: bigint, balance?: bigint) {
  const view = renderApp('/home', { ...SIGNED_IN, ...(balance === undefined ? {} : { balance }) });
  await heading('Balance');
  const state: TopUpState = { from: '/send/review', need: { fee, locks: 0n } };
  act(() => void history.navigate?.('/top-up', { state }));
  return view;
}

describe('a top-up for a transaction, which the wallet can cover', () => {
  it('moves whatever that costs, and leaves the usual 2 XLM after it', async () => {
    await forSend(327_400_000n);
    expect(await screen.findByText('For a network fee of about 32.74 XLM.')).toBeTruthy();
    expect(screen.getByText('32.76 XLM')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm with passkey' })).toBeTruthy();
  });
});

describe('a top-up the wallet cannot cover', () => {
  it('shows the empty-fee line with the amount to send to the fee account, and no confirm button', async () => {
    renderApp('/top-up', { signedIn: true, fee: 'low', balance: 10_000_000n });
    await heading('Top up fee balance');
    expect(await screen.findByText('Send 1.18 XLM or more to your Relay account from an exchange or another wallet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
    await click('Show Relay account', 'link');
  });

  it('asks for what a transaction needs, and has no confirm button', async () => {
    await forSend(327_400_000n, 125_000_000n);
    expect(await screen.findByText('Fee balance is too low')).toBeTruthy();
    expect(screen.getByText(/^Send 32\.74 XLM or more/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
  });

  it('asks for that too when the fee account cannot pay for the top-up', async () => {
    const { service } = await forSend(60_800_000n);
    vi.spyOn(service, 'prepare').mockReturnValue({ state: () => 'fee-short', subscribe: () => () => undefined, retry: () => undefined, refresh: () => undefined, release: () => undefined });
    expect(await screen.findByText(/^Send 6\.08 XLM or more/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
  });
});

describe('two actions prepared at once', () => {
  it('sizes the top-up for the one that is short', async () => {
    const { service } = renderApp('/settings/protection/pk-1?turn=on&state=between', SIGNED_IN);
    const prepare = service.prepare.bind(service);
    vi.spyOn(service, 'prepare').mockImplementation((action) => {
      const handle = prepare(action);
      if (action.kind !== 'protection' || action.step !== 'step2') return handle;
      return { ...handle, state: () => 'fee-short', cost: () => ({ fee: 60_800_000n, locks: 0n, feeBalance: 20_000_000n }) };
    });
    // The other, prepared after it, is ready.
    expect(await screen.findByText(/^The network fee is about 6\.08 XLM/)).toBeTruthy();
    await click('Top up fee balance', 'link');
    expect(await screen.findByText('For a network fee of about 6.08 XLM.')).toBeTruthy();
    expect(screen.getByText('6.10 XLM')).toBeTruthy();
  });
});

describe('a top-up opened by itself', () => {
  it('is not sized for a transaction that was found short before and left', async () => {
    renderApp('/send', { ...SIGNED_IN, fee: 'low', flags: { networkFee: 60_800_000n } });
    await review('40');
    await screen.findByText('Fee balance is too low');
    await click('Cancel', 'link');
    await click('Top up fee balance', 'link');
    expect(await screen.findByText('Your fee balance is running low.')).toBeTruthy();
    expect(screen.getByText('1.20 XLM')).toBeTruthy();
    expect(screen.queryByText(/^For a network fee/)).toBeNull();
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
    // A local build is not signed: nothing to check.
    expect(about.queryByRole('link', { name: 'Verify this build' })).toBeNull();
    await click('OK');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the link to check the build, under About', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function about(network: 'mainnet' | 'testnet') {
    vi.stubEnv('VITE_BUILD_COMMIT', '839962e'.padEnd(40, '0'));
    renderApp('/settings', SIGNED_IN, 'en', undefined, network);
    await heading('Settings');
    await click('About');
    const sheet = within(await screen.findByRole('dialog', { name: 'About' }));
    expect(sheet.getByText('Build').nextElementSibling?.textContent).toBe('839962e');
    return sheet;
  }

  it('is there in a released mainnet wallet', async () => {
    const link = (await about('mainnet')).getByRole('link', { name: 'Verify this build' });
    expect(link.getAttribute('href')).toBe(VERIFY_BUILD_URL);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('is not there in a testnet wallet, whose builds are not signed', async () => {
    expect((await about('testnet')).queryByRole('link', { name: 'Verify this build' })).toBeNull();
  });

  it('leads to a section DEVELOPMENT.md has', () => {
    const anchors = [...development.matchAll(/^#+ (.+)$/gm)].map(([, title = '']) => title.toLowerCase().replaceAll(' ', '-'));
    expect(anchors).toContain(new URL(VERIFY_BUILD_URL).hash.slice(1));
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
