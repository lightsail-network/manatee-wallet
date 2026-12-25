import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PasskeyPanel } from '../src/design/components';
import { I18nProvider } from '../src/i18n';
import { MockWalletService } from '../src/wallet/mock/MockWalletService';
import { TapPrompt } from '../src/wallet/mock/TapPrompt';
import type { PromptWhat } from '../src/wallet/types';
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

describe('what the passkey panel says', () => {
  function panel() {
    const prompt = new TapPrompt();
    const { container } = render(
      <I18nProvider locale="en">
        <PasskeyPanel control={prompt} />
      </I18nProvider>,
    );
    return { prompt, says: () => [container.querySelector('b')?.textContent, container.querySelector('.line')?.textContent] };
  }

  const SAVE = 'Save it in a password manager or on a security key.';
  const NEW = 'The passkey you just created.';
  it.each<[PromptWhat | undefined, string, string]>([
    [{ kind: 'create', name: 'manatee#03' }, 'Create manatee#03', SAVE],
    [{ kind: 'create', name: null }, 'Create your new passkey', SAVE],
    [{ kind: 'confirm', passkey: 'new', name: 'manatee#03' }, 'Confirm with manatee#03', NEW],
    [{ kind: 'confirm', passkey: 'new', name: null }, 'Confirm with your new passkey', NEW],
    [{ kind: 'confirm', passkey: 'current', name: 'manatee#01' }, 'Confirm with manatee#01', 'The passkey you signed in with.'],
    [undefined, 'Confirm with your passkey', 'Use Face ID, your fingerprint or your device PIN when your device asks.'],
  ])('%j', (what, title, line) => {
    const { prompt, says } = panel();
    act(() => void prompt.wait(what));
    expect(says()).toEqual([title, line]);
  });

  it('says what comes before its prompt is up, where it is told', () => {
    render(
      <I18nProvider locale="en">
        <PasskeyPanel control={new TapPrompt()} ahead={{ kind: 'confirm', passkey: 'current', name: 'manatee#01' }} />
      </I18nProvider>,
    );
    expect(screen.getByText('Confirm with manatee#01')).toBeTruthy();
    expect(screen.queryByText('Tap to continue')).toBeNull();
  });

  it('stays as it was until the next prompt is up', () => {
    const { prompt, says } = panel();
    act(() => void prompt.wait({ kind: 'create', name: 'manatee#03' }));
    act(() => prompt.activate());
    expect(prompt.state().waiting).toBe(false);
    expect(says()).toEqual(['Create manatee#03', SAVE]);
    act(() => void prompt.wait({ kind: 'confirm', passkey: 'new', name: 'manatee#03' }));
    expect(says()).toEqual(['Confirm with manatee#03', NEW]);
  });
});
