import { describe, expect, it } from 'vitest';
import { MAINNET, TESTNET } from '../config/networks';
import { topUpPlan as planFor } from './common';

const XLM = 10_000_000n;
const locked = 15n * XLM / 10n;
const TOP_UP_FEE_ALLOWANCE = XLM / 50n;
const TOP_UP_MARGIN = XLM / 10n;
const topUpPlan = (p: Parameters<typeof planFor>[1]) => planFor(MAINNET, p);

describe('how much a top-up moves', () => {
  it('tops up a testnet fee account that holds what the default rules keep, from a wallet that has it', () => {
    // 1.1422312 spendable, as a wallet set up before testnet had amounts of its own: 198.8577688 short of 200.
    const plan = planFor(TESTNET, { balance: locked + 11_422_312n, locked, walletBalance: 8892n * XLM, need: null });
    expect(plan).toEqual({ move: 1_988_577_688n + TESTNET.feeRules.topUpFee, sendToFeeAccount: null });
    // Down to what a top-up itself costs there.
    expect(planFor(TESTNET, { balance: locked + XLM / 10n, locked, walletBalance: 8892n * XLM, need: null }).sendToFeeAccount).toBeNull();
    expect(planFor(TESTNET, { balance: locked + XLM / 20n, locked, walletBalance: 8892n * XLM, need: null }).move).toBe(0n);
  });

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

  it('goes by the network’s amounts: on testnet back to 200 XLM, and for any call within its limit', () => {
    const plan = (spendable: bigint, need: bigint | null) => planFor(TESTNET, { balance: locked + spendable, locked, walletBalance: 5000n * XLM, need });
    expect(plan(90n * XLM, null)).toEqual({ move: 1101n * XLM / 10n, sendToFeeAccount: null });
    expect(plan(200n * XLM, null)).toEqual({ move: 0n, sendToFeeAccount: null });
    expect(plan(150n * XLM, 300n * XLM)).toEqual({ move: 1601n * XLM / 10n, sendToFeeAccount: null });
    expect(plan(XLM, null)).toEqual({ move: 1991n * XLM / 10n, sendToFeeAccount: null });
    expect(plan(XLM / 20n, null)).toEqual({ move: 0n, sendToFeeAccount: 19995n * XLM / 100n });
  });
});
