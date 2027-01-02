import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { muxAddress } from '@manatee/core';
import { SAMPLE_ACCOUNT, SAMPLE_CONTRACT } from '../../src/wallet/mock/fixtures';
import { click, heading, renderApp, tapPasskey, type } from '../renderApp';

const toggle = () => screen.getByRole('switch', { name: 'To an exchange, or with a memo' });

describe('listed exchange deposits', () => {
  const binance = 'GABFQIK63R2NETJM7T673EAMZN4RJLLGP3OFUEJU5SZVTGWUKULZJNL6';
  const coinbase = 'GDZHDOITT5W2S35LVJZRLUAUXLU7UEDEAN4R7O4VA5FFGKG7RHC4NPSC';
  const kraken = 'GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM';
  const testExchange = 'GATESTEXCHANGEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEWLZ';

  it.each([
    ['Binance', binance, 'mainnet'],
    ['MEXC', 'GCDBX7GTQWJFTAJCJUGV4KXJZE6Q527YRLW75GYDJ2ODSVBOXCS4W7VS', 'mainnet'],
    ['Test', testExchange, 'testnet'],
  ] as const)('locks Relay, requires a nonblank memo and preserves the %s details on review and back', async (name, address, network) => {
    const { service } = renderApp('/send', { signedIn: true }, 'en', undefined, network);
    const lookup = vi.spyOn(service, 'memoRequired');
    const prepare = vi.spyOn(service, 'prepareSend');
    await screen.findByText('1,284.50 XLM');
    type('To', ` ${address.toLowerCase()}\n`);
    const relay = screen.getByRole('switch', { name: 'Send to an exchange' });
    expect(relay.getAttribute('aria-checked')).toBe('true');
    expect(relay.hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('textbox', { name: 'To', description: new RegExp(name) })).toBeTruthy();
    expect(within(screen.getByText(name)).getByRole('img', { name: 'Exchange' })).toBeTruthy();
    const memo = screen.getByLabelText('Memo');
    expect(memo.hasAttribute('required')).toBe(true);
    expect(memo.hasAttribute('aria-invalid')).toBe(false);
    type('Amount', '40');
    await click('Review');
    expect(document.activeElement).toBe(memo);
    expect(memo.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter the memo from your deposit page.')).toBeTruthy();
    type('Memo', '   ');
    await click('Review');
    expect(prepare).not.toHaveBeenCalled();
    type('Memo', '0042');
    await click('Review');
    await heading('You are sending');
    expect(prepare).toHaveBeenCalledWith({ to: address, amount: '40', relay: { memo: '0042' } });
    expect(screen.getByText(name)).toBeTruthy();
    expect(screen.getByText('0042')).toBeTruthy();
    await click('Back', 'link');
    await screen.findByDisplayValue('0042');
    expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('requires a fresh memo when switching between the two Bybit deposit accounts', async () => {
    renderApp('/send', { signedIn: true });
    await screen.findByText('1,284.50 XLM');
    type('To', 'GDT7ARDYZRBXXYOCSQ3MUMISTITSSRWZI6KR2A5L5Q3KB4QIZHGYMTIH');
    expect(screen.getByText('Bybit')).toBeTruthy();
    expect(screen.getByLabelText('Memo').hasAttribute('required')).toBe(true);
    type('Memo', '00123456');
    type('Amount', '40');
    type('To', 'GC7IYMZAKIPQSS7XX5DADZLZ3NZBRPTYA3ZADOFYOX3SGR5LVGDQTOSF');
    expect(screen.getByText('Bybit')).toBeTruthy();
    expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true);
    expect(screen.queryByDisplayValue('00123456')).toBeNull();
    await click('Review');
    expect(screen.getByText('Enter the memo from your deposit page.')).toBeTruthy();
  });

  it.each([
    ['Kraken', kraken, 'mainnet'],
    ['Test', testExchange, 'testnet'],
  ] as const)('requires a memo for the shared %s address and preserves the full M address without a memo', async (name, address, network) => {
    const { service } = renderApp('/send', { signedIn: true }, 'en', undefined, network);
    const prepare = vi.spyOn(service, 'prepareSend');
    const muxed = muxAddress(address, 4417229n);
    await screen.findByText('1,284.50 XLM');
    type('To', address);
    expect(screen.getByText(name)).toBeTruthy();
    expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true);
    expect(screen.getByLabelText('Memo').hasAttribute('required')).toBe(true);
    type('Memo', '123');
    type('To', muxed);
    const relay = screen.getByRole('switch');
    expect(relay.getAttribute('aria-checked')).toBe('true');
    expect(relay.hasAttribute('disabled')).toBe(false);
    expect(screen.getByLabelText('Memo').hasAttribute('required')).toBe(false);
    type('Amount', '40');
    await click('Review');
    await heading('You are sending');
    expect(prepare).toHaveBeenCalledWith({ to: muxed, amount: '40', relay: { memo: '' } });
    expect(screen.getByText(name)).toBeTruthy();
    expect(document.querySelector('.to .addr-text')?.textContent).toBe(muxed);
    expect(screen.queryByText('Memo')).toBeNull();
  });

  it('clears the memo and updates the Chinese label and switch when scanning or changing recipients', async () => {
    const { scanner } = renderApp('/send', { signedIn: true }, 'zhHans');
    vi.spyOn(scanner, 'scan').mockResolvedValue(coinbase);
    await screen.findByLabelText('收款地址');
    type('收款地址', binance);
    type('Memo', '123');
    await click('扫码');
    const tag = await screen.findByText('Coinbase');
    expect(within(tag).getByRole('img', { name: '交易所' })).toBeTruthy();
    expect(screen.getByText('必填')).toBeTruthy();
    expect(screen.queryByDisplayValue('123')).toBeNull();
    await click('下一步');
    expect(screen.getByText('请填写交易所充值页上的 Memo。')).toBeTruthy();
    type('收款地址', SAMPLE_ACCOUNT);
    await waitFor(() => expect(screen.getByRole('button', { name: '下一步' }).hasAttribute('aria-disabled')).toBe(false));
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByLabelText('Memo')).toBeNull();
    expect(screen.queryByText('Coinbase')).toBeNull();
  });

  it.each([
    ['mainnet', binance],
    ['testnet', testExchange],
  ] as const)('rejects direct and blank-memo drafts on %s even if the form was bypassed', async (network, address) => {
    const { service } = renderApp('/send', { signedIn: true }, 'en', undefined, network);
    await screen.findByText('1,284.50 XLM');
    for (const relay of [undefined, { memo: '' }, { memo: '  ' }]) {
      expect(await service.prepareSend({ to: address.toLowerCase(), amount: '1', relay })).toEqual({
        ok: false, errors: [{ field: 'memo', reason: 'required' }],
      });
    }
  });

  it.each([
    ['testnet', binance],
    ['mainnet', testExchange],
    ['local', testExchange],
  ] as const)('does not label or restrict another network’s deposit address on %s', async (network, address) => {
    const { service } = renderApp('/send', { signedIn: true }, 'en', undefined, network);
    await screen.findByText('1,284.50 XLM');
    type('To', address);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review' }).hasAttribute('aria-disabled')).toBe(false));
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('img', { name: 'Exchange' })).toBeNull();
    expect((await service.prepareSend({ to: address, amount: '1' })).ok).toBe(true);
  });
});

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
    expect(screen.getByText('This number is too large for a memo.')).toBeTruthy();
    type('Memo', '18446744073709551615');
    expect(field.hasAttribute('aria-invalid')).toBe(false);
    expect(screen.queryByText(/This number is too large for a memo/)).toBeNull();
  });

  it('explains both memo errors in Chinese and keeps an empty memo valid', async () => {
    renderApp('/send', { signedIn: true }, 'zhHans');
    await screen.findByLabelText('收款地址');
    type('收款地址', SAMPLE_ACCOUNT);
    fireEvent.click(screen.getByRole('switch'));
    type('Memo', '海'.repeat(10));
    expect(screen.getByText('Memo 太长，最多可输入 9 个字符。')).toBeTruthy();
    type('Memo', '9'.repeat(30));
    expect(screen.getByText('这个数字太大，不能用作 Memo。')).toBeTruthy();
    type('Memo', '');
    expect(screen.getByLabelText('Memo').hasAttribute('aria-invalid')).toBe(false);
    expect(screen.queryByText(/这个数字太大，不能用作 Memo/)).toBeNull();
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

describe('listed assets in the Relay account', () => {
  it('adds only after the passkey, including when a first confirmation was cancelled', async () => {
    const { service } = renderApp('/send', { signedIn: true, assets: { EURC: 200_000_000n } });
    const change = vi.spyOn(service, 'changeRelayAsset');
    await click(/^Asset/);
    await click(/^EURC/);
    await heading('Send EURC');
    type('To', SAMPLE_ACCOUNT);
    fireEvent.click(toggle());
    type('Amount', '5');
    await click('Review');
    await click('Confirm with passkey');
    await screen.findByRole('button', { name: /Confirm with your passkey/ });
    service.passkeyPrompt.cancel();
    await screen.findByRole('button', { name: 'Confirm with passkey' });
    expect(change).not.toHaveBeenCalled();
    expect((await service.getBalances()).feeAssets).toEqual([]);
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');
    expect(change).toHaveBeenCalledTimes(1);
    const after = await service.getBalances();
    expect(after.assets[0]?.balance).toBe(150_000_000n);
    expect(after.feeAssets).toMatchObject([{ code: 'EURC', balance: 0n }]);
  });

  it('adds from Receive in one tap, retries a stopped addition, and offers top-up before a fourth asset', async () => {
    const { service } = renderApp('/receive', { signedIn: true, flags: { operationStopsOnce: true } });
    const before = await service.getBalances();
    const prompt = vi.spyOn(service.passkeyPrompt, 'wait');
    fireEvent.click(await screen.findByRole('switch'));
    await click('Add an asset');
    expect(screen.queryByRole('button', { name: /^XLM/ })).toBeNull();
    await click(/^USDC/);
    await heading('Adding USDC did not finish');
    await click('Try again');
    await screen.findByText('USDC');
    await click('Add an asset');
    expect(screen.queryByRole('button', { name: /^USDC/ })).toBeNull();
    await click(/^EURC/);
    await screen.findByText('EURC');
    await click('Add an asset');
    await click(/^AQUA/);
    await screen.findByText('AQUA');
    await click('Add an asset');
    await click(/^PYUSD/);
    await heading('Fee balance is too low to add PYUSD');
    expect(within(screen.getByRole('dialog')).getByRole('link', { name: 'Top up fee balance' })).toBeTruthy();
    await click('Close');
    const after = await service.getBalances();
    expect(after.feeLocked - before.feeLocked).toBe(15_000_000n);
    expect(before.fee - after.fee).toBe(15_000_300n);
    expect(after.feeState).toBe('low');
    expect(after.feeAssets.map((a) => a.code)).toEqual(['USDC', 'EURC', 'AQUA']);
    expect(prompt).not.toHaveBeenCalled();
  });

  it('shows the amount already moved on a stopped removal and retries without moving it twice', async () => {
    const { service } = renderApp('/settings/fee-account', { signedIn: true, feeAssets: { USDC: 125_000_000n }, flags: { operationStopsOnce: true } });
    const before = await service.getBalances();
    const prompt = vi.spyOn(service.passkeyPrompt, 'wait');
    await click('Remove');
    await heading('Remove USDC?');
    await click('Keep it');
    expect((await service.getBalances()).feeAssets).toEqual(before.feeAssets);
    await click('Remove');
    await click('Remove USDC');
    await heading('Removing USDC did not finish');
    expect(screen.getByText('12.50 USDC to your wallet').className).toBe('done');
    expect(screen.getByText('Removing USDC from Relay account').className).toBe('now');
    await click('Try again');
    await screen.findByText('USDC removed.');
    await waitFor(() => expect(screen.queryByText('Remove')).toBeNull());
    const after = await service.getBalances();
    expect(after.assets[0]?.balance).toBe(125_000_000n);
    expect(after.feeLocked).toBe(before.feeLocked - 5_000_000n);
    expect(after.feeAssets).toEqual([]);
    await click('Add an asset');
    await click(/^USDC/);
    await screen.findByText('USDC added.');
    expect(prompt).not.toHaveBeenCalled();
  });

  it('shows four in full on Receive and folds from five, including XLM', async () => {
    const { unmount } = renderApp('/receive?state=relay', { signedIn: true, feeAssets: { USDC: 0n, AQUA: 0n, BTC: 0n } });
    expect(await screen.findAllByRole('listitem')).toHaveLength(4);
    unmount();
    renderApp('/receive?state=relay', { signedIn: true, feeAssets: { USDC: 0n, AQUA: 42_000_000_000n, EURC: 0n, BTC: 0n } });
    await screen.findByText('4,200.00 AQUA arrived. Moving into your wallet in about 2 minutes.');
    expect(screen.queryByText('BTC')).toBeNull();
    await click('2 more');
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText('BTC')).toBeTruthy();
  });

  it('names the asset on Home and moves it in full without removing it from the Relay account', async () => {
    const { service } = renderApp('/home', { signedIn: true, feeAssets: { AQUA: 42_000_000_000n } });
    await screen.findByText('Moving 4,200.00 AQUA from your Relay account into your wallet');
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    try {
      await screen.findByRole('link', { name: /^AQUA/ });
      const balances = await service.getBalances();
      expect(balances.feeAssets).toMatchObject([{ code: 'AQUA', balance: 0n }]);
      expect(balances.assets).toMatchObject([{ code: 'AQUA', balance: 42_000_000_000n }]);
    } finally {
      now.mockRestore();
    }
  });
});

describe('what the Relay account keeps', () => {
  const page = '/settings/fee-account';
  const pick = async (amount: string) => {
    await click(/^Amount to keep/);
    await heading('Amount to keep');
    fireEvent.click(screen.getByRole('radio', { name: amount }));
    await click('Save');
  };

  it('is raised without a passkey, then topped up to with one', async () => {
    const { service } = renderApp(page, { signedIn: true });
    const before = await service.getBalances();
    const prompt = vi.spyOn(service.passkeyPrompt, 'wait');
    await click(/^Amount to keep/);
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
    await click('Close');
    await pick('10 XLM');
    await heading('Top up fee balance');
    expect(screen.getByText('To keep 10 XLM.')).toBeTruthy();
    expect(prompt).not.toHaveBeenCalled();
    expect((await service.getBalances()).feeLocked).toBe(before.feeLocked + 5_000_000n);
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Fee balance topped up');
    await click('Back', 'link');
    await screen.findByRole('button', { name: /^Amount to keep.*10 XLM/ });
    expect((await service.getBalances()).fee).toBeGreaterThanOrEqual(100_000_000n);
  });

  it('stays chosen when the top-up is put off', async () => {
    const { service } = renderApp(page, { signedIn: true });
    await pick('5 XLM');
    await heading('Top up fee balance');
    await click('Not now', 'link');
    await screen.findByRole('button', { name: /^Amount to keep.*5 XLM/ });
    expect((await service.getBalances()).feeTarget).toBe(50_000_000n);
  });

  it('is lowered with no passkey, says what moves, and frees what the choice locked', async () => {
    const { service } = renderApp(page, { signedIn: true, keep: 100_000_000n });
    const before = await service.getBalances();
    const prompt = vi.spyOn(service.passkeyPrompt, 'wait');
    await pick('2 XLM');
    await screen.findByText(/ XLM moves into your wallet in about 2 minutes\.$/);
    const after = await service.getBalances();
    expect(after.feeLocked).toBe(before.feeLocked - 5_000_000n);
    expect(after.feeTarget).toBe(20_000_000n);
    expect(prompt).not.toHaveBeenCalled();
  });

  it('retries a change that stopped, and says when the fee balance is too low for it', async () => {
    const first = renderApp(page, { signedIn: true, keep: 100_000_000n, flags: { operationStopsOnce: true } });
    await pick('5 XLM');
    await heading('Changing to 5\u00a0XLM did not finish');
    await click('Try again');
    await screen.findByRole('button', { name: /^Amount to keep.*5 XLM/ });
    first.unmount();
    renderApp(page, { signedIn: true, fee: 'empty' });
    await pick('5 XLM');
    await heading('Fee balance is too low to change this');
  });
});
