import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { canSkipRecoveryWords } from '../../src/app/devSkip';
import { click, heading, renderApp } from '../renderApp';

const SKIP = 'Skip the words (development only)';

describe('skipping the recovery words while developing', () => {
  it('is offered only in development builds, and never on mainnet', () => {
    expect(canSkipRecoveryWords('testnet', true)).toBe(true);
    expect(canSkipRecoveryWords('local', true)).toBe(true);
    expect(canSkipRecoveryWords('mainnet', true)).toBe(false);
    expect(canSkipRecoveryWords('testnet', false)).toBe(false);
  });

  it('on testnet, goes from the recovery code to activation through the real check, without the words shown or typed', async () => {
    renderApp('/create/recovery-code', { creation: { stage: 'recovery-code' } }, 'en', undefined, 'testnet');
    await heading('Save your recovery code');
    await click(SKIP);
    await heading('Check your recovery code');
    // The asked words are filled in and checked as if typed; then the next step.
    await heading('Activate your wallet');
  });

  it('is not there on mainnet', async () => {
    renderApp('/create/recovery-code', { creation: { stage: 'recovery-code' } }, 'en', undefined, 'mainnet');
    await heading('Save your recovery code');
    expect(screen.queryByRole('button', { name: SKIP })).toBeNull();
  });
});
