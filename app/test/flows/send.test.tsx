import { describe, expect, it, vi } from 'vitest';
import { act, screen } from '@testing-library/react';
import { NetworkUnavailable } from '../../src/wallet/errors';
import { SAMPLE_ACCOUNT, SAMPLE_CONTRACT } from '../../src/wallet/mock/fixtures';
import { muxAddress } from '@manatee/core';
import { fakePreparation } from '../fakes';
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
  it('does not poll Send while funds are moving in from Relay', async () => {
    vi.useFakeTimers();
    try {
      const { service } = renderApp('/send', { ...SIGNED_IN, feeAssets: { USDC: 10n } });
      const read = vi.spyOn(service, 'getBalances');
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByText('1,284.50 XLM')).toBeTruthy();
      type('Amount', '40');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends with one passkey confirmation', async () => {
    const { service } = renderApp('/send', SIGNED_IN);
    await fillSend(SAMPLE_ACCOUNT, '40');
    expect(document.querySelector('.to .addr-text')?.textContent).toBe(SAMPLE_ACCOUNT);
    expect(await screen.findByText('about 0.01 XLM')).toBeTruthy();
    expect(screen.getByText('1,244.50 XLM')).toBeTruthy();
    const read = vi.spyOn(service, 'getBalances');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');
    expect(screen.getByText('40.00 XLM to GDXK…T2LM')).toBeTruthy();
    expect(screen.getByText('0.01 XLM')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'View on StellarExpert' }).getAttribute('href')).toMatch(/^https:\/\/stellar\.expert\/explorer\/public\/tx\//);
    expect(screen.queryByText('1,244.50 XLM')).toBeNull();
    expect(read).not.toHaveBeenCalled();
    await click('Back to home', 'link');
    await heading('Balance');
    expect(await screen.findByText('1,244.50')).toBeTruthy();
  });

  it('never shows the pre-send balance on the way back from Sent to Home', async () => {
    const { service } = renderApp('/send', SIGNED_IN);
    await fillSend(SAMPLE_ACCOUNT, '150');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');

    // Keep Home's first render visible until the new balance is available.
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const getBalances = service.getBalances.bind(service);
    vi.spyOn(service, 'getBalances').mockImplementationOnce(() => wait.then(getBalances));
    await click('Back to home', 'link');
    await heading('Balance');
    expect(screen.queryByText('1,284.50')).toBeNull();
    expect(screen.queryByText('1,134.50')).toBeNull();
    await act(async () => release());
    expect(await screen.findByText('1,134.50')).toBeTruthy();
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
    expect(notice.closest('.notice')?.textContent).toContain('40.00\u00a0XLM to GDXK…T2LM');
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
    // An address that is right: nothing is said about it.
    type('To', SAMPLE_ACCOUNT);
    expect(document.getElementById('to-msg')?.textContent).toBe('');
    // No field for a muxed ID: an exchange that wants one gives an M address.
    expect(screen.queryByRole('button', { name: /muxed ID/ })).toBeNull();
    type('Amount', '1500');
    expect(screen.getByText('That is more than you have. You can send up to 1,284.50 XLM.')).toBeTruthy();
    type('Amount', '1.123456789');
    expect(screen.getByText('Use at most 7 decimal places for XLM.')).toBeTruthy();
    type('Amount', '1,5');
    expect(screen.getByText('Use a dot for decimals, like 1.5.')).toBeTruthy();
    await click('Max');
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('1284.50');
  });

  it('sends to a pasted M address as it is, in one confirmation', async () => {
    renderApp('/send', SIGNED_IN);
    const m = muxAddress(SAMPLE_ACCOUNT, 4417229n);
    await heading('Send XLM');
    await screen.findByText('1,284.50 XLM');
    type('To', m);
    expect(document.getElementById('to-msg')?.textContent).toBe('');
    type('Amount', '40');
    await click('Review');
    await heading('You are sending');
    // Under "To": the address, and nothing that guesses what it is.
    expect(document.querySelector('.to')?.textContent).toBe(`To${m}${m}`);
    expect(document.querySelector('.notice')).toBeNull();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');
    expect(screen.getByText(`40.00 XLM to ${m.slice(0, 4)}…${m.slice(-4)}`)).toBeTruthy();
  });

  it('takes a pasted W address with its muxed ID built in', async () => {
    renderApp('/send', SIGNED_IN);
    await heading('Send XLM');
    const w = muxAddress(SAMPLE_CONTRACT, 58210n);
    type('To', w);
    expect(document.getElementById('to-msg')?.textContent).toBe('');
    type('Amount', '25');
    await click('Review');
    await heading('You are sending');
    expect(document.querySelector('.to .addr-text')?.textContent).toBe(w);
    expect(document.querySelector('.notice.warn')).toBeNull();
  });

  it('reviews a send to a smart wallet without a warning', async () => {
    renderApp('/send', SIGNED_IN);
    await fillSend(SAMPLE_CONTRACT, '25');
    expect(document.querySelector('.to .addr-text')?.textContent).toBe(SAMPLE_CONTRACT);
    expect(document.querySelector('.notice.warn')).toBeNull();
  });
});

describe('topping up the fee balance', () => {
  it('brings a low fee balance back to 2.00 XLM', async () => {
    renderApp('/home', { ...SIGNED_IN, fee: 'low' });
    await heading('Balance');
    expect(await screen.findByText('Fee balance is low')).toBeTruthy();
    expect(screen.getByText(/0\.82 XLM left\./)).toBeTruthy();
    await click('Top up fee balance', 'link');
    await heading('Top up fee balance');
    expect(await screen.findByText('1.20 XLM')).toBeTruthy();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Fee balance topped up');
    expect(await screen.findByText('2.00 XLM')).toBeTruthy();
    expect(screen.getByText('1,283.30 XLM')).toBeTruthy();
    expect(screen.queryByText('-')).toBeNull();
    await click('Back to home', 'link');
    await heading('Balance');
    await screen.findByText('1,283.30');
    expect(screen.queryByText('Fee balance is low')).toBeNull();
  });

  it('shows the confirmed top-up while balances load and keeps it confirmed if the read fails', async () => {
    const { service } = renderApp('/top-up', { ...SIGNED_IN, fee: 'low' });
    await screen.findByText('1.20 XLM');
    let fail!: () => void;
    const waiting = new Promise<never>((_, reject) => { fail = () => reject(new NetworkUnavailable()); });
    const read = vi.spyOn(service, 'getBalances').mockReturnValueOnce(waiting);
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Fee balance topped up');
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText('-')).toHaveLength(2);
    expect(screen.queryByText('2.00 XLM')).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to home' })).toBeTruthy();

    await act(async () => fail());
    expect(screen.getByRole('heading', { name: 'Fee balance topped up' })).toBeTruthy();
    expect(screen.queryByText('Fee balance')).toBeNull();
    expect(screen.queryByText('-')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(await service.getPendingSubmission()).toBeNull();
    await click('Back to home', 'link');
    expect(await screen.findByText('1,283.30')).toBeTruthy();
  });

  it('points to the fee account when the fee balance is empty', async () => {
    renderApp('/home', { ...SIGNED_IN, fee: 'empty' });
    expect(await screen.findByText('Fee balance is empty')).toBeTruthy();
    await click('Show Relay account', 'link');
    await heading('Relay account');
  });
});

describe('sends the chain would refuse', () => {
  it('says how long a send signed and not sent is held back', async () => {
    const { service } = renderApp('/send', SIGNED_IN);
    vi.spyOn(service, 'prepare').mockReturnValue(fakePreparation('refused', { kind: 'signed-not-sent' }).handle);
    await fillSend(SAMPLE_ACCOUNT, '40');
    expect((await screen.findByRole('alert')).textContent).toBe('Not sent. Try again in about 10 minutes, after your approval expires.');
  });

  it('says what the network fee came to when that was far over the one shown', async () => {
    const { service } = renderApp('/send', SIGNED_IN);
    const refused = fakePreparation('refused', { kind: 'fee-too-high', fee: 12_500_000n }).handle;
    vi.spyOn(service, 'prepare').mockReturnValue(refused);
    await fillSend(SAMPLE_ACCOUNT, '40');
    expect((await screen.findByRole('alert')).textContent).toBe('The network fee came to 1.25\u00a0XLM, more than shown. Nothing was sent.');
    await click('Try again');
    expect(refused.retry).toHaveBeenCalled();
  });
});
