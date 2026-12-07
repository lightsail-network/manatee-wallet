import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CopyButton } from '../src/design/components';
import { I18nProvider } from '../src/i18n';

afterEach(() => vi.restoreAllMocks());

function renderButton() {
  render(
    <I18nProvider locale="en">
      <CopyButton text="ocean gentle" label="Copy the words" />
    </I18nProvider>,
  );
}

describe('the copy button', () => {
  it('says Copied only when the clipboard took the text', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(() => Promise.resolve()) } });
    renderButton();
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('Copied')).toBeTruthy();
  });

  it('says it could not copy when the clipboard refuses', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(() => Promise.reject(new Error('denied'))) } });
    renderButton();
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('Could not copy')).toBeTruthy();
    expect(screen.queryByText('Copied')).toBeNull();
  });
});
