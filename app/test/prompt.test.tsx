import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { MockWalletService } from '../src/wallet/mock/MockWalletService';
import { TapPrompt } from '../src/wallet/mock/TapPrompt';
import { click, heading, renderApp } from './renderApp';

const PANEL = { name: /Confirm with your passkey/ };

describe('the passkey panel', () => {
  it('asks for a tap when the ceremony needs one', async () => {
    renderApp('/signin');
    await heading('Sign in with your passkey');
    await click('Sign in with a passkey');
    await waitFor(() => expect(screen.getByRole('button', PANEL).getAttribute('aria-disabled')).toBe('false'));
    expect(screen.getByText('Tap to continue')).toBeTruthy();
  });

  it('only waits, untappable, when the system prompt is already up', async () => {
    const prompt = new TapPrompt(false);
    const service = new MockWalletService({ speed: 0, prompt });
    renderApp('/signin', {}, 'en', service);
    await heading('Sign in with your passkey');
    await click('Sign in with a passkey');
    await waitFor(() => expect(prompt.state()).toEqual({ waiting: true, needsTap: false }));
    const panel = screen.getByRole('button', PANEL);
    expect(panel.getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByText('Tap to continue')).toBeNull();
    fireEvent.click(panel);
    expect(prompt.state().waiting).toBe(true);
    await click('Cancel');
    expect(await screen.findByRole('button', { name: 'Sign in with a passkey' })).toBeTruthy();
  });
});
