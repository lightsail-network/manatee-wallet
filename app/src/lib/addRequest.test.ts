import { describe, expect, it } from 'vitest';
import { qrPath } from '../design/components/QrCode';
import { QR_MAX_CHARACTERS, requestFitsQr } from './addRequest';

describe('add request text', () => {
  it('goes in a QR code up to what one holds at level M', () => {
    expect(requestFitsQr('MANATEE-ADD-1.' + 'A'.repeat(QR_MAX_CHARACTERS - 14))).toBe(true);
    expect(requestFitsQr('MANATEE-ADD-1.' + 'A'.repeat(QR_MAX_CHARACTERS - 13))).toBe(false);
    // The longest that fits is drawn; one more character is too many for the library.
    expect(qrPath('A'.repeat(QR_MAX_CHARACTERS)).size).toBe(177);
    expect(() => qrPath('A'.repeat(QR_MAX_CHARACTERS + 1))).toThrow();
  });
});
