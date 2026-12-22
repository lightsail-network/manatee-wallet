import { describe, expect, it } from 'vitest';
import { MAINNET } from '../config/networks';
import { topUpPlan as planFor } from './common';

const XLM = 10_000_000n;
const locked = 15n * XLM / 10n;
const TOP_UP_FEE_ALLOWANCE = XLM / 50n;
const TOP_UP_MARGIN = XLM / 10n;
const topUpPlan = (p: Parameters<typeof planFor>[1]) => planFor(MAINNET, p);

describe('how much a top-up moves', () => {
  it('restores 2 XLM spendable when nothing pending needs more', () => {
    // 0.9 spendable: 1.1 short, plus the top-up's own fee.
    expect(topUpPlan({ balance: locked + 9n * XLM / 10n, locked, walletBalance: 100n * XLM, need: null })).toEqual({ move: 11n * XLM / 10n + TOP_UP_FEE_ALLOWANCE, sendToFeeAccount: null });
    expect(topUpPlan({ balance: locked + 2n * XLM, locked, walletBalance: 100n * XLM, need: null })).toEqual({ move: 0n, sendToFeeAccount: null });
    // A small need below 2 changes nothing.
    expect(topUpPlan({ balance: locked + 9n * XLM / 10n, locked, walletBalance: 100n * XLM, need: XLM / 100n }).move).toBe(11n * XLM / 10n + TOP_UP_FEE_ALLOWANCE);
  });

  it('brings what a pending transaction needs plus a margin, when that is more than 2 XLM', () => {
    // A transaction needing 3 XLM (a large restore) with 1.5 spendable.
    const plan = topUpPlan({ balance: locked + 15n * XLM / 10n, locked, walletBalance: 100n * XLM, need: 3n * XLM });
    expect(plan).toEqual({ move: 3n * XLM + TOP_UP_MARGIN - 15n * XLM / 10n + TOP_UP_FEE_ALLOWANCE, sendToFeeAccount: null });
  });

  it('asks for XLM sent to the fee account when the wallet cannot cover it, or it is beyond any sensible top-up', () => {
    expect(topUpPlan({ balance: locked, locked, walletBalance: XLM / 2n, need: null })).toEqual({ move: 0n, sendToFeeAccount: 2n * XLM });
    // A 43.4 XLM restore of archived shared code: never a top-up.
    expect(topUpPlan({ balance: locked + 15n * XLM / 10n, locked, walletBalance: 1000n * XLM, need: 434n * XLM / 10n })).toEqual({ move: 0n, sendToFeeAccount: 434n * XLM / 10n + TOP_UP_MARGIN - 15n * XLM / 10n });
  });

  it('asks for XLM from outside when the fee account cannot even pay for the top-up', () => {
    const locked = 15n * XLM / 10n;
    expect(topUpPlan({ balance: locked, locked, walletBalance: 100n * XLM, need: null })).toEqual({ move: 0n, sendToFeeAccount: 2n * XLM });
    expect(topUpPlan({ balance: locked + XLM / 100n, locked, walletBalance: 100n * XLM, need: null }).move).toBe(0n);
  });

  it('goes by the network’s amounts, where it has its own', () => {
    const network = {
      feeRules: { ...MAINNET.feeRules, keepSpendable: 20n * XLM, topUpFee: XLM / 10n, topUpMost: 100n * XLM },
      amounts: { ...MAINNET.amounts, topUpMargin: XLM },
    };
    const plan = (spendable: bigint, need: bigint | null) => planFor(network, { balance: locked + spendable, locked, walletBalance: 5000n * XLM, need });
    expect(plan(9n * XLM, null)).toEqual({ move: 111n * XLM / 10n, sendToFeeAccount: null });
    expect(plan(20n * XLM, null)).toEqual({ move: 0n, sendToFeeAccount: null });
    expect(plan(15n * XLM, 30n * XLM)).toEqual({ move: 161n * XLM / 10n, sendToFeeAccount: null });
    expect(plan(15n * XLM, 150n * XLM)).toEqual({ move: 0n, sendToFeeAccount: 136n * XLM });
    // Down to what the top-up itself costs.
    expect(plan(XLM / 10n, null)).toEqual({ move: 20n * XLM, sendToFeeAccount: null });
    expect(plan(XLM / 20n, null)).toEqual({ move: 0n, sendToFeeAccount: 1995n * XLM / 100n });
  });
});
