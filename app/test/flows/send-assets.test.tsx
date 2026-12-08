import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { SAMPLE_ACCOUNT, SAMPLE_CONTRACT } from '../../src/wallet/mock/fixtures';
import { click, heading, renderApp, tapPasskey, type } from '../renderApp';

const HOLDING = { signedIn: true, assets: { BTC: 41_250n, USDC: 2_500_000_000n, XRF: 20_000_000_000n } } as const;

async function chooseAsset(code: string) {
  fireEvent.click(await screen.findByRole('button', { name: /^Asset/ }));
  const sheet = await screen.findByRole('dialog', { name: 'Asset' });
  fireEvent.click(within(sheet).getByRole('button', { name: new RegExp(`^${code}`) }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

describe('choosing what to send', () => {
  it('has no asset field when only XLM is held', async () => {
    renderApp('/send', { signedIn: true });
    await heading('Send XLM');
    await screen.findByText('1,284.50 XLM');
    expect(screen.queryByRole('button', { name: /^Asset/ })).toBeNull();
  });

  it('lists XLM first, then held assets in order with balances; a tap chooses and closes', async () => {
    renderApp('/send', HOLDING);
    await heading('Send XLM');
    const field = await screen.findByRole('button', { name: /^Asset/ });
    await waitFor(() => expect(field.textContent).toBe('XLMStellar1,284.50'));
    fireEvent.click(field);
    const sheet = await screen.findByRole('dialog', { name: 'Asset' });
    const rows = within(sheet).getAllByRole('button').filter((b) => b.classList.contains('pick'));
    expect(rows.map((r) => r.textContent)).toEqual(['XLMStellar1,284.50', 'USDCcircle.com250.00', 'BTCultracapital.xyz0.004125', 'XXRFreflector.network2,000.00']); // X: the letter of an asset without an icon
    // No radio circles: the current one is tinted (aria-current).
    expect(within(sheet).queryAllByRole('radio')).toHaveLength(0);
    expect(rows[0]?.getAttribute('aria-current')).toBe('true');
    fireEvent.click(rows[1] as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await heading('Send USDC');
    expect(screen.getByText('250.00 USDC')).toBeTruthy();
    expect(document.querySelector('.amount-box .unit')?.textContent).toBe('USDC');
    expect(field.textContent).toBe('USDCcircle.com250.00');
  });

  it('leaves the choice as it was on Close, on Escape and on a tap outside', async () => {
    renderApp('/send', HOLDING);
    await heading('Send XLM');
    await chooseAsset('USDC');
    for (const leave of ['close', 'escape', 'outside'] as const) {
      fireEvent.click(screen.getByRole('button', { name: /^Asset/ }));
      const sheet = await screen.findByRole('dialog', { name: 'Asset' });
      expect(within(sheet).getByRole('button', { name: /^USDC/ }).getAttribute('aria-current')).toBe('true');
      if (leave === 'close') fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
      if (leave === 'escape') fireEvent.keyDown(document, { key: 'Escape' });
      if (leave === 'outside') fireEvent.click(sheet.parentElement as HTMLElement);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await heading('Send USDC');
    }
  });

  it('puts the whole balance in with Max: all of an asset, and all the XLM as before (fees come from the fee account)', async () => {
    renderApp('/send', HOLDING);
    await heading('Send XLM');
    await screen.findByText('1,284.50 XLM');
    fireEvent.click(screen.getByRole('button', { name: 'Max' }));
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('1284.50');
    await chooseAsset('BTC');
    fireEvent.click(screen.getByRole('button', { name: 'Max' }));
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('0.004125');
  });

  it('checks the amount against the chosen asset, in its code', async () => {
    renderApp('/send', HOLDING);
    await heading('Send XLM');
    await chooseAsset('USDC');
    type('Amount', '300');
    expect(await screen.findByText('That is more than you have. You can send up to 250.00 USDC.')).toBeTruthy();
  });
});

describe('sending another asset', () => {
  it('reviews the amount in the asset, the asset with its domain and the fee in XLM, then sends it', async () => {
    const { service } = renderApp('/send', HOLDING);
    await heading('Send XLM');
    await chooseAsset('USDC');
    type('To', SAMPLE_CONTRACT);
    type('Amount', '100');
    await click('Review');
    await heading('You are sending');
    expect(document.querySelector('.review-amount')?.textContent).toBe('100.00USDC');
    expect(document.querySelector('.review-asset')?.textContent).toBe('USDC · circle.com');
    expect(screen.getByText('about 0.01 XLM')).toBeTruthy();
    expect(screen.getByText('150.00 USDC')).toBeTruthy();
    expect(screen.getByText('Only send if the receiving app can handle USDC, or the USDC may be lost for good.')).toBeTruthy();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');
    expect(screen.getByText(/^100\.00 USDC to C/)).toBeTruthy();
    expect(screen.getByText('150.00 USDC')).toBeTruthy();
    const balances = await service.getBalances();
    expect(balances.wallet).toBe(12_845_000_000n);
    expect(balances.assets.find((a) => a.code === 'USDC')?.balance).toBe(1_500_000_000n);
  });

  it("refuses an account that can't hold it, under the address, before anything is signed", async () => {
    const { service } = renderApp('/send', { ...HOLDING, flags: { noTrustline: true } });
    await heading('Send XLM');
    await chooseAsset('USDC');
    type('To', SAMPLE_ACCOUNT);
    type('Amount', '100');
    await click('Review');
    expect(await screen.findByText('This account can’t receive USDC · circle.com yet.')).toBeTruthy();
    expect(screen.getByLabelText('To').getAttribute('aria-invalid')).toBe('true');
    await heading('Send USDC');
    expect(screen.queryByRole('heading', { name: 'You are sending' })).toBeNull();
    // Another asset, or another address, and the line goes.
    await chooseAsset('XLM');
    expect(screen.queryByText(/can’t receive/)).toBeNull();
    // A contract needs nothing more.
    await chooseAsset('USDC');
    type('To', SAMPLE_CONTRACT);
    await click('Review');
    await heading('You are sending');
    expect((await service.getBalances()).assets.find((a) => a.code === 'USDC')?.balance).toBe(2_500_000_000n);
  });

  it('refuses on the review too when the trustline went in the meantime: the passkey is never asked for', async () => {
    const { service } = renderApp('/send', HOLDING);
    await heading('Send XLM');
    await chooseAsset('USDC');
    type('To', SAMPLE_ACCOUNT);
    type('Amount', '100');
    // The form's own check passes as Review is tapped; the trustline goes right after.
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    service.setTrustlines(false);
    await heading('You are sending');
    expect(await screen.findByText('This account can’t receive USDC · circle.com yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Confirm with your passkey/ })).toBeNull();
  });
});
