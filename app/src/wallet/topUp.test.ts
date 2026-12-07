import { describe, expect, it } from 'vitest';
import { TOP_UP_FEE_ALLOWANCE, TOP_UP_MARGIN, topUpPlan } from './common';

const XLM = 10_000_000n;
const locked = 15n * XLM / 10n;

describe('how much a top-up moves', () => {
  it('restores 1.5 XLM spendable when nothing pending needs more, as before', () => {
    // 0.9 spendable: 0.6 short, plus the top-up's own fee.
    expect(topUpPlan({ balance: locked + 9n * XLM / 10n, locked, walletBalance: 100n * XLM, need: null })).toEqual({ move: 6n * XLM / 10n + TOP_UP_FEE_ALLOWANCE, sendToFeeAccount: null });
    expect(topUpPlan({ balance: locked + 2n * XLM, locked, walletBalance: 100n * XLM, need: null })).toEqual({ move: 0n, sendToFeeAccount: null });
    // A small need below 1.5 changes nothing.
    expect(topUpPlan({ balance: locked + 9n * XLM / 10n, locked, walletBalance: 100n * XLM, need: XLM / 100n }).move).toBe(6n * XLM / 10n + TOP_UP_FEE_ALLOWANCE);
  });

  it('brings what a pending transaction needs plus a margin, when that is more than 1.5 XLM', () => {
    // A transaction needing 3 XLM (a large restore) with 1.5 spendable.
    const plan = topUpPlan({ balance: locked + 15n * XLM / 10n, locked, walletBalance: 100n * XLM, need: 3n * XLM });
    expect(plan).toEqual({ move: 3n * XLM + TOP_UP_MARGIN - 15n * XLM / 10n + TOP_UP_FEE_ALLOWANCE, sendToFeeAccount: null });
  });

  it('asks for XLM sent to the fee account when the wallet cannot cover it, or it is beyond any sensible top-up', () => {
    expect(topUpPlan({ balance: locked, locked, walletBalance: XLM / 2n, need: null })).toEqual({ move: 0n, sendToFeeAccount: 15n * XLM / 10n });
    // A 43.4 XLM restore of archived shared code: never a top-up.
    expect(topUpPlan({ balance: locked + 15n * XLM / 10n, locked, walletBalance: 1000n * XLM, need: 434n * XLM / 10n })).toEqual({ move: 0n, sendToFeeAccount: 434n * XLM / 10n + TOP_UP_MARGIN - 15n * XLM / 10n });
  });

  it('asks for XLM from outside when the fee account cannot even pay for the top-up', () => {
    const locked = 15n * XLM / 10n;
    expect(topUpPlan({ balance: locked, locked, walletBalance: 100n * XLM, need: null })).toEqual({ move: 0n, sendToFeeAccount: 15n * XLM / 10n });
    expect(topUpPlan({ balance: locked + XLM / 100n, locked, walletBalance: 100n * XLM, need: null }).move).toBe(0n);
  });
});
