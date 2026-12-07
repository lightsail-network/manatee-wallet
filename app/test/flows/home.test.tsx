import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { heading, renderApp } from '../renderApp';

describe('the balance on home', () => {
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
