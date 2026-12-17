import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Coin } from '../../src/design/components';
import { fallbackColour } from '../../src/lib/assets';
import { NetworkUnavailable } from '../../src/wallet/errors';
import { click, heading, renderApp, tapPasskey } from '../renderApp';

describe('the balance on home', () => {
  it('keeps the balance when returning from Settings and opening Send while offline', async () => {
    const { service } = renderApp('/signin');
    await click('Sign in with a passkey');
    await tapPasskey();
    await screen.findByText('1,284.50');
    await click(/^Passkeys and settings/, 'link');
    await screen.findByText('manatee#01');

    // Hold the refresh open so a fast response cannot hide a blank first render.
    let fail!: (error: Error) => void;
    const read = vi.spyOn(service, 'getBalances').mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    await click('Home', 'link');
    await heading('Balance');
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getByText('1,284.50').hasAttribute('aria-busy')).toBe(false);
    await act(async () => fail(new NetworkUnavailable()));
    expect(screen.getByText('1,284.50')).toBeTruthy();

    service.setNetworkDown(true);
    await click('Send', 'link');
    await heading('Send XLM');
    expect(screen.getByText('1,284.50 XLM')).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('discards the displayed balance if an RPC change finishes while Home is open', async () => {
    const { service } = renderApp('/home', { signedIn: true });
    await screen.findByText('1,284.50');
    service.setNetworkDown(true);
    await act(async () => {
      await service.saveNetwork({ mode: 'custom', url: 'https://rpc.example.org' });
    });
    expect(screen.queryByText('1,284.50')).toBeNull();
    expect(await screen.findByText('Could not reach the network.')).toBeTruthy();
  });

  it('shows two decimals, rounded toward zero, and sizes itself by its length', async () => {
    renderApp('/home', { signedIn: true, balance: 99_968_034_848n });
    await heading('Balance');
    const amount = await screen.findByText('9,996.80');
    expect(amount.getAttribute('style')).toContain('--digits: 7;');
  });

  it('shows a very large balance whole', async () => {
    renderApp('/home', { signedIn: true, balance: 123_456_789_012_345_678n });
    await heading('Balance');
    expect(await screen.findByText('12,345,678,901.23')).toBeTruthy();
  });
});

const MANY = { yXLM: 5_000_000_000n, USDC: 2_500_000_000n, AQUA: 184_000_000_000n, BTC: 41_250n, EURC: 1_200_000_000n, XRF: 20_000_000_000n } as const;

describe('other assets on home', () => {
  it('shows none of the card when only XLM is held', async () => {
    renderApp('/home', { signedIn: true });
    await heading('Balance');
    await screen.findByText('1,284.50');
    expect(screen.queryByRole('heading', { name: 'Other assets' })).toBeNull();
  });

  it('lists the held assets in our order with code, issuer domain and balance, at least two decimals and up to seven', async () => {
    renderApp('/home', { signedIn: true, assets: { BTC: 41_250n, USDC: 2_500_000_000n, AQUA: 184_000_000_000n } });
    await heading('Balance');
    const card = (await screen.findByRole('heading', { name: 'Other assets' })).closest('section') as HTMLElement;
    await waitFor(() => expect(within(card).getAllByRole('link')).toHaveLength(3));
    const rows = within(card).getAllByRole('link').map((row) => row.textContent);
    expect(rows).toEqual(['USDCcircle.com250.00', 'AQUAaqua.network18,400.00', 'BTCultracapital.xyz0.004125']);
    // Three fit: nothing is folded.
    expect(within(card).queryByRole('button')).toBeNull();
  });

  it('folds all but three behind "N more", which opens to all and becomes "Show less"', async () => {
    renderApp('/home', { signedIn: true, assets: MANY });
    await heading('Balance');
    const toggle = await screen.findByRole('button', { name: '3 more' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const fold = document.getElementById(toggle.getAttribute('aria-controls') ?? '') as HTMLElement;
    expect(fold.classList.contains('open')).toBe(false);
    // Shown: the first three in our order; folded: the rest, also in order.
    const card = toggle.closest('section') as HTMLElement;
    expect([...card.querySelectorAll('.asset-name b')].map((b) => b.textContent)).toEqual(['USDC', 'EURC', 'AQUA', 'yXLM', 'BTC', 'XRF']);
    expect([...fold.querySelectorAll('.asset-name b')].map((b) => b.textContent)).toEqual(['yXLM', 'BTC', 'XRF']);
    // Their icons peek out of the toggle row.
    expect(toggle.querySelectorAll('.peek .coin')).toHaveLength(3);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(fold.classList.contains('open')).toBe(true);
    expect(toggle.textContent).toContain('Show less');
    fireEvent.click(toggle);
    expect(toggle.textContent).toContain('3 more');
  });

  it('draws the first letter, in a colour from the code, for an asset without an icon', () => {
    // Every mainnet asset has an icon; a network file's asset (the local TEST) may not.
    const { container } = render(<Coin asset={{ code: 'TEST', icon: null }} />);
    const coin = container.querySelector('.coin') as HTMLElement;
    expect(coin.textContent).toBe('T');
    expect(coin.querySelector('img')).toBeNull();
    expect(coin.style.getPropertyValue('--c')).toBe(fallbackColour('TEST'));
  });

  it('falls back to the letter when an icon file does not load', async () => {
    renderApp('/home', { signedIn: true, assets: { USDC: 1n } });
    await heading('Balance');
    const img = (await screen.findByRole('link', { name: /USDC/ })).querySelector('.coin img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('/coins/USDC.svg');
    fireEvent.error(img);
    const coin = (await screen.findByRole('link', { name: /USDC/ })).querySelector('.coin') as HTMLElement;
    await waitFor(() => expect(coin.textContent).toBe('U'));
  });


  it('opens Send with the asset chosen when a row is tapped', async () => {
    renderApp('/home', { signedIn: true, assets: { USDC: 2_500_000_000n } });
    await heading('Balance');
    fireEvent.click(await screen.findByRole('link', { name: /USDC/ }));
    await heading('Send USDC');
    expect(await screen.findByText('250.00 USDC')).toBeTruthy();
  });
});
