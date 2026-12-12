import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { muxAddress } from '@manatee/core';
import { SAMPLE_ACCOUNT, SAMPLE_CONTRACT } from '../../src/wallet/mock/fixtures';
import { click, heading, renderApp, tapPasskey, type } from '../renderApp';

const toggle = () => screen.getByRole('switch', { name: 'To an exchange, or with a memo' });

describe('sending through the Relay account', () => {
  it('defaults to Relay for a G address declaring SEP-29, with an optional memo and a reversible choice', async () => {
    const { service } = renderApp('/send', { signedIn: true });
    const lookup = vi.spyOn(service, 'memoRequired').mockResolvedValue(true);
    const prepare = vi.spyOn(service, 'prepareSend');
    await screen.findByText('1,284.50 XLM');
    type('To', 'GABC');
    type('To', SAMPLE_CONTRACT);
    type('To', muxAddress(SAMPLE_CONTRACT, 1n));
    type('To', muxAddress(SAMPLE_ACCOUNT, 1n));
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(lookup).not.toHaveBeenCalled();

    type('To', SAMPLE_ACCOUNT.toLowerCase());
    await screen.findByLabelText('Memo');
    expect(lookup).toHaveBeenCalledWith(SAMPLE_ACCOUNT);
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    type('Amount', '40');
    await click('Review');
    await heading('You are sending');
    expect(prepare).toHaveBeenLastCalledWith({ to: SAMPLE_ACCOUNT, amount: '40', relay: { memo: '' } });
    await click('Back', 'link');
    await screen.findByLabelText('Memo');
    fireEvent.click(toggle());
    await click('Review');
    await heading('You are sending');
    expect(prepare).toHaveBeenLastCalledWith({ to: SAMPLE_ACCOUNT, amount: '40' });
    await click('Back', 'link');
    await heading('Send XLM');
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('ignores late defaults after an address change or a manual toggle and still allows Review if the lookup fails', async () => {
    const { service } = renderApp('/send', { signedIn: true });
    let resolve!: (required: boolean) => void;
    const lookup = vi.spyOn(service, 'memoRequired').mockImplementation(() => new Promise<boolean>((done) => { resolve = done; }));
    await screen.findByText('1,284.50 XLM');
    type('Amount', '2');
    type('To', SAMPLE_ACCOUNT);
    const review = screen.getByRole('button', { name: 'Review' });
    expect(review.getAttribute('aria-disabled')).toBe('true');
    type('To', muxAddress(SAMPLE_ACCOUNT, 3n));
    await act(async () => resolve(true));
    expect(toggle().getAttribute('aria-checked')).toBe('false');

    type('To', SAMPLE_ACCOUNT);
    fireEvent.click(toggle());
    type('Memo', '5000');
    await act(async () => resolve(false));
    expect(screen.getByDisplayValue('5000')).toBeTruthy();
    type('To', '');
    lookup.mockRejectedValueOnce(new Error('offline'));
    type('To', SAMPLE_ACCOUNT);
    await waitFor(() => expect(review.hasAttribute('aria-disabled')).toBe(false));
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByLabelText('Memo')).toBeNull();
    await click('Review');
    await heading('You are sending');
  });

  it('offers the switch only for G and M, resets it on a new address, and keeps a memo when going back', async () => {
    renderApp('/send', { signedIn: true });
    await screen.findByText('1,284.50 XLM');
    for (const address of ['', SAMPLE_CONTRACT, muxAddress(SAMPLE_CONTRACT, 1n)]) {
      type('To', address);
      expect(screen.queryByRole('switch')).toBeNull();
    }
    type('To', SAMPLE_ACCOUNT);
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    await click('About this question');
    expect(screen.getByText(/Exchanges often/).hidden).toBe(false);
    fireEvent.click(toggle());
    type('Memo', '4417229');
    type('To', muxAddress(SAMPLE_ACCOUNT, 3n));
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle());
    type('Memo', '海'.repeat(10));
    type('Amount', '40');
    await click('Review');
    expect(screen.getByLabelText('Memo').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Memo is too long. Maximum 9 characters.')).toBeTruthy();
    type('Memo', 'Order 42');
    expect(screen.queryByText(/Memo is too long/)).toBeNull();
    await click('Review');
    await heading('You are sending');
    expect(screen.getByText('Order 42')).toBeTruthy();
    await click('Back', 'link');
    await heading('Send XLM');
    expect(await screen.findByDisplayValue('Order 42')).toBeTruthy();
    await click('Review');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');
  });

  it('counts whole characters that fit without shortening a pasted memo or treating leading zeroes as an ID', async () => {
    renderApp('/send', { signedIn: true });
    await screen.findByText('1,284.50 XLM');
    type('To', SAMPLE_ACCOUNT);
    fireEvent.click(toggle());
    const field = screen.getByLabelText('Memo');
    for (const [text, limit] of [
      ['a'.repeat(29), 28], ['0'.repeat(29), 28], ['海'.repeat(9) + 'ab', 10],
      ['🙂'.repeat(8), 7], ['👩‍💻'.repeat(3), 2], ['e\u0301'.repeat(10), 9],
    ] as const) {
      type('Memo', text);
      const description = `Memo is too long. Maximum ${limit} characters.`;
      expect(screen.getByRole('textbox', { name: 'Memo', description })).toBe(field);
      expect(screen.getByDisplayValue(text)).toBe(field);
    }
    type('Memo', '18446744073709551616');
    expect(screen.getByText('Memo ID is too large. Check the number.')).toBeTruthy();
    type('Memo', '18446744073709551615');
    expect(field.hasAttribute('aria-invalid')).toBe(false);
    expect(screen.queryByText(/Memo ID is too large/)).toBeNull();
  });

  it('explains both memo errors in Chinese and keeps an empty memo valid', async () => {
    renderApp('/send', { signedIn: true }, 'zh');
    await screen.findByLabelText('收款地址');
    type('收款地址', SAMPLE_ACCOUNT);
    fireEvent.click(screen.getByRole('switch'));
    type('Memo', '海'.repeat(10));
    expect(screen.getByText('Memo 太长，最多可输入 9 个字符。')).toBeTruthy();
    type('Memo', '9'.repeat(30));
    expect(screen.getByText('Memo 数字过大，请核对。')).toBeTruthy();
    type('Memo', '');
    expect(screen.getByLabelText('Memo').hasAttribute('aria-invalid')).toBe(false);
    expect(screen.queryByText(/Memo 数字过大/)).toBeNull();
  });

  it('also relays without a memo and keeps both steps if the classic payment fails', async () => {
    renderApp('/send', { signedIn: true, flags: { relayPaymentFails: true } });
    await screen.findByText('1,284.50 XLM');
    type('To', SAMPLE_ACCOUNT);
    fireEvent.click(toggle());
    type('Amount', '150');
    await click('Review');
    await heading('You are sending');
    expect(screen.queryByText('Memo')).toBeNull();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Not sent');
    expect(screen.getByText('Wallet to Relay account').className).toBe('done');
    expect(screen.getByText('Relay account to GDXK…T2LM').className).toBe('failed');
    expect(screen.getByText('The 150.00 XLM is in your Relay account. It returns to your wallet by itself in about 2 minutes.')).toBeTruthy();
    expect(screen.queryByText('Change amount')).toBeNull();
  });
});
