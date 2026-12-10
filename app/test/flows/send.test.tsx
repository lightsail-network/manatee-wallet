import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { SAMPLE_ACCOUNT, SAMPLE_CONTRACT } from '../../src/wallet/mock/fixtures';
import { muxAddress } from '@manatee/core';
import { act } from '@testing-library/react';
import { click, heading, history, renderApp, tapPasskey, type } from '../renderApp';

const SIGNED_IN = { signedIn: true } as const;

async function fillSend(to: string, amount: string) {
  await heading('Send XLM');
  await screen.findByText('1,284.50 XLM');
  type('To', to);
  type('Amount', amount);
  await click('Review');
  await heading('You are sending');
}

describe('sending XLM', () => {
  it('sends with one passkey confirmation', async () => {
    renderApp('/send', SIGNED_IN);
    await fillSend(SAMPLE_ACCOUNT, '40');
    expect(screen.getByText('Stellar account')).toBeTruthy();
    expect(screen.getByText('about 0.01 XLM')).toBeTruthy();
    expect(screen.getByText('1,244.50 XLM')).toBeTruthy();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');
    expect(screen.getByText('40.00 XLM to GDXK…T2LM')).toBeTruthy();
    expect(screen.getByText('1,244.50 XLM')).toBeTruthy();
    await click('Back to home', 'link');
    await heading('Balance');
    expect(await screen.findByText('1,244.50')).toBeTruthy();
  });

  it('cannot be confirmed again through the back button once sent', async () => {
    renderApp('/home', SIGNED_IN);
    await heading('Balance');
    await click('Send', 'link');
    await fillSend(SAMPLE_ACCOUNT, '40');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');
    act(() => history.back());
    // Not the review with its confirm button: a fresh, empty send form.
    await heading('Send XLM');
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
    expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe('');
  });

  it('does not ask for the passkey when a new account would get under 1 XLM', async () => {
    renderApp('/send', SIGNED_IN);
    await fillSend(SAMPLE_ACCOUNT, '0.5');
    await click('Confirm with passkey');
    await heading('Not sent');
    expect(screen.getByText('GDXK…T2LM is a new account, which needs at least 1 XLM. Nothing was sent.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Confirm with your passkey/ })).toBeNull();
    await click('Change amount', 'link');
    await heading('Send XLM');
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('0.5');
    expect((screen.getByLabelText('To') as HTMLTextAreaElement).value).toBe(SAMPLE_ACCOUNT);
  });

  it('tries the same signed send again when the network did not answer', async () => {
    const { service } = renderApp('/send', { ...SIGNED_IN, flags: { sendNoAnswerOnce: true } });
    await fillSend(SAMPLE_ACCOUNT, '40');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Not confirmed yet');
    expect(screen.getByText('The network did not answer in time. Trying again is safe and cannot send twice.')).toBeTruthy();
    await click('Try again');
    await heading('Sent');
    // Sent once, not twice.
    expect((await service.getBalances()).wallet).toBe(12_445_000_000n);
  });

  it('keeps an unconfirmed send in sight after going home: Home leads back to it, Send waits for it', async () => {
    renderApp('/send', { ...SIGNED_IN, flags: { sendNoAnswerOnce: true } });
    await fillSend(SAMPLE_ACCOUNT, '40');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Not confirmed yet');
    await click('Back to home', 'link');
    await heading('Balance');
    const notice = await screen.findByText('Not confirmed yet');
    expect(notice.closest('.notice')?.textContent).toContain('40.00 XLM to GDXK…T2LM');
    // A new send waits until this one is settled.
    await click('Send', 'link');
    await heading('Send XLM');
    expect(await screen.findByText('Not confirmed yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
    await click('Try again', 'link');
    await heading('Sent');
  });

  it('checks the form as it is typed', async () => {
    renderApp('/send', SIGNED_IN);
    await heading('Send XLM');
    await screen.findByText('1,284.50 XLM');
    type('To', SAMPLE_ACCOUNT.slice(0, 47));
    expect(screen.getByText('This address is incomplete: it has 47 of 56 characters. Copy it again in full.')).toBeTruthy();
    type('To', 'SADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP54X');
    expect(screen.getByText(/This is a secret key, not an address/)).toBeTruthy();
    type('To', SAMPLE_ACCOUNT);
    expect(screen.getByText('Stellar account GDXK…T2LM')).toBeTruthy();
    // No field for a muxed ID: an exchange that wants one gives an M address.
    expect(screen.queryByRole('button', { name: /muxed ID/ })).toBeNull();
    type('Amount', '1500');
    expect(screen.getByText('That is more than you have. You can send up to 1,284.50 XLM.')).toBeTruthy();
    type('Amount', '1.123456789');
    expect(screen.getByText('XLM goes down to 7 decimal places. Shorten the amount.')).toBeTruthy();
    type('Amount', '1,5');
    expect(screen.getByText('Use a dot for decimals, like 1.5.')).toBeTruthy();
    await click('Max');
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('1284.50');
  });

  it('sends to a pasted M address as it is, with the exchange note, in one confirmation', async () => {
    renderApp('/send', SIGNED_IN);
    const m = muxAddress(SAMPLE_ACCOUNT, 4417229n);
    await heading('Send XLM');
    await screen.findByText('1,284.50 XLM');
    type('To', m);
    expect(screen.getByText('Address with a muxed ID built in.')).toBeTruthy();
    type('Amount', '40');
    await click('Review');
    await heading('You are sending');
    expect(screen.getByText('Exchange address with a muxed ID built in')).toBeTruthy();
    expect(document.querySelector('.to .addr-text')?.textContent).toBe(m);
    expect(screen.getByText("Some exchanges don't credit deposits from smart wallets yet, so send a small amount first.")).toBeTruthy();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');
    expect(screen.getByText(`40.00 XLM to ${m.slice(0, 4)}…${m.slice(-4)}`)).toBeTruthy();
  });

  it('takes a pasted W address with its muxed ID built in', async () => {
    renderApp('/send', SIGNED_IN);
    await heading('Send XLM');
    type('To', muxAddress(SAMPLE_CONTRACT, 58210n));
    expect(screen.getByText('Address with a muxed ID built in.')).toBeTruthy();
    type('Amount', '25');
    await click('Review');
    await heading('You are sending');
    expect(screen.getByText('Smart wallet or app address with a muxed ID built in')).toBeTruthy();
    expect(screen.getByText('Only send if the receiving app can handle XLM, or the XLM may be lost for good.')).toBeTruthy();
  });

  it('warns before sending to a smart wallet', async () => {
    renderApp('/send', SIGNED_IN);
    await fillSend(SAMPLE_CONTRACT, '25');
    expect(screen.getByText('Smart wallet or app address')).toBeTruthy();
    expect(screen.getByText('Only send if the receiving app can handle XLM, or the XLM may be lost for good.')).toBeTruthy();
  });
});

describe('topping up the fee balance', () => {
  it('brings a low fee balance back to 1.50 XLM', async () => {
    renderApp('/home', { ...SIGNED_IN, fee: 'low' });
    await heading('Balance');
    expect(await screen.findByText('Fee balance is low')).toBeTruthy();
    expect(screen.getByText(/0\.82 XLM left\./)).toBeTruthy();
    await click('Top up fee balance', 'link');
    await heading('Top up fee balance');
    expect(await screen.findByText('0.68 XLM')).toBeTruthy();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Fee balance topped up');
    expect(screen.getByText('1.50 XLM')).toBeTruthy();
    expect(screen.getByText('1,283.82 XLM')).toBeTruthy();
    await click('Back to home', 'link');
    await heading('Balance');
    await screen.findByText('1,283.82');
    expect(screen.queryByText('Fee balance is low')).toBeNull();
  });

  it('points to the fee account when the fee balance is empty', async () => {
    renderApp('/home', { ...SIGNED_IN, fee: 'empty' });
    expect(await screen.findByText('Fee balance is empty')).toBeTruthy();
    await click('Show fee account', 'link');
    await heading('Fee account');
  });
});

describe('sends the chain would refuse or lose', () => {
  it('asks for an explicit yes before sending to a C address with nothing there', async () => {
    renderApp('/send', { ...SIGNED_IN, flags: { sendNoContract: true } });
    await fillSend(SAMPLE_CONTRACT, '25');
    expect(await screen.findByText('Nothing is at this address. XLM sent here cannot be recovered.')).toBeTruthy();
    const confirm = screen.getByRole('button', { name: 'Confirm with passkey' });
    expect(confirm.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Send it anyway' }));
    await waitFor(() => expect(confirm.getAttribute('aria-disabled')).toBeNull());
  });

  it('says what the network fee would be when it is over the limit', async () => {
    renderApp('/send', { ...SIGNED_IN, flags: { preparationFeeTooHighOnce: true } });
    await fillSend(SAMPLE_ACCOUNT, '40');
    expect((await screen.findByRole('alert')).textContent).toBe('The network fee would be 1.25 XLM, over the 1 XLM limit. Nothing was sent.');
  });
});
