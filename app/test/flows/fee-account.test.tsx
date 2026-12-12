import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import jsQR from 'jsqr';
import { FEE_ACCOUNT } from '../../src/wallet/mock/fixtures';
import { heading, renderApp } from '../renderApp';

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
