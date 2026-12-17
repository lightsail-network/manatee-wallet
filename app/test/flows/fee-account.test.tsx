import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import jsQR from 'jsqr';
import { FEE_ACCOUNT, WALLET_ADDRESS } from '../../src/wallet/mock/fixtures';
import { click, heading, renderApp } from '../renderApp';

/** Reads the QrCode SVG (one path of 1x1 modules) back with jsQR. */
function decodeQr(svg: Element): string | undefined {
  const size = Number(svg.getAttribute('viewBox')?.split(' ')[2]);
  const d = svg.querySelector('path')?.getAttribute('d') ?? '';
  const quiet = 4;
  const scale = 4;
  const side = (size + quiet * 2) * scale;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const [, x, y] of d.matchAll(/M(\d+) (\d+)/g)) {
    for (let dy = 0; dy < scale; dy += 1) {
      for (let dx = 0; dx < scale; dx += 1) {
        const i = (((Number(y) + quiet) * scale + dy) * side + (Number(x) + quiet) * scale + dx) * 4;
        data[i] = data[i + 1] = data[i + 2] = 0;
      }
    }
  }
  return jsQR(data, side, side)?.data;
}

describe('the fee account screen', () => {
  it('shows a QR code of the fee account address', async () => {
    renderApp('/settings/fee-account', { signedIn: true });
    await heading('Relay account');
    const qr = await screen.findByRole('img', { name: 'QR code' });
    expect(decodeQr(qr)).toBe(FEE_ACCOUNT);
    expect(screen.getByText(FEE_ACCOUNT)).toBeTruthy();
  });
});

it('drops cached Relay assets on Receive if the first refresh fails', async () => {
  const { service } = renderApp('/receive', { signedIn: true, feeAssets: { USDC: 0n } });
  await service.getBalances();
  service.setNetworkDown(true);
  fireEvent.click(await screen.findByRole('switch'));
  await screen.findByText('Could not check which assets this address accepts');
  expect(screen.queryByText('USDC')).toBeNull();
  expect(screen.queryByText('Add an asset')).toBeNull();
  expect(service.lastBalances()?.feeAssets[0]?.code).toBe('USDC');
  service.setNetworkDown(false);
  await click('Try again');
  expect(await screen.findByText('USDC')).toBeTruthy();
});

it('switches the receive address, QR code and copy action together, including offline', async () => {
  const copied: string[] = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { copied.push(value); } } });
  const { service } = renderApp('/receive', { signedIn: true, flags: { networkDown: true } });
  const toggle = await screen.findByRole('switch', { name: 'Sender needs a G address' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  const qr = () => decodeQr(screen.getByRole('img', { name: 'QR code' }));
  expect(qr()).toBe(WALLET_ADDRESS);
  await click('Copy wallet address');
  await click('About this switch');
  expect(screen.getByText(/Some exchanges and wallets/).hidden).toBe(false);
  fireEvent.click(toggle);
  await heading('Relay account address');
  expect(qr()).toBe(FEE_ACCOUNT);
  expect(screen.getByText(FEE_ACCOUNT)).toBeTruthy();
  expect(await screen.findByText('Could not check which assets this address accepts')).toBeTruthy();
  expect(screen.queryByText('Add an asset')).toBeNull();
  service.setNetworkDown(false);
  await click('Try again');
  await screen.findByText('This address accepts only');
  service.setNetworkDown(true);
  fireEvent(document, new Event('visibilitychange'));
  await screen.findByText('Could not check which assets this address accepts');
  expect(screen.queryByText('This address accepts only')).toBeNull();
  expect(qr()).toBe(FEE_ACCOUNT);
  await click('Copy address');
  expect(copied).toEqual([WALLET_ADDRESS, FEE_ACCOUNT]);
  fireEvent.click(toggle);
  expect(qr()).toBe(WALLET_ADDRESS);
  expect(screen.queryByText(FEE_ACCOUNT)).toBeNull();
});
