import { describe, expect, it } from 'vitest';
import { MAINNET } from '../config/networks';
import { topUpQuote } from './topUp';

const XLM = 10_000_000n;
const TOP_UP_FEE = 2n * XLM / 100n;
const locked = 15n * XLM / 10n;

/** With `spendable` in the fee account (below zero: more is locked than there is), for a transaction that needs `fee`. */
const quote = (spendable: bigint, wallet: bigint, fee: bigint | null = null, network: Pick<typeof MAINNET, 'feeRules'> = MAINNET) =>
  topUpQuote(network, { feeAccount: { balance: locked + spendable, locked, spendable: spendable > 0n ? spendable : 0n }, wallet, need: fee === null ? null : { fee, locks: 0n } });

describe('how much a top-up moves', () => {
  it('brings the fee account to 2 XLM spendable, and its own fee', () => {
    const shortBy = 11n * XLM / 10n;
    const move = shortBy + TOP_UP_FEE;
    expect(quote(9n * XLM / 10n, 100n * XLM)).toEqual({ move, shortBy, forFee: null, feeNow: 9n * XLM / 10n, feeAfter: 2n * XLM, walletNow: 100n * XLM, walletAfter: 100n * XLM - move });
    expect(quote(2n * XLM, 100n * XLM)).toMatchObject({ move: 0n, shortBy: 0n, feeAfter: 2n * XLM });
  });

  it('brings it to that over what a transaction needs, whatever that comes to', () => {
    const fee = 3274n * XLM / 100n;
    expect(quote(2n * XLM, 100n * XLM, fee)).toMatchObject({ move: fee + TOP_UP_FEE, shortBy: fee, forFee: fee, feeAfter: fee + 2n * XLM });
    // What it locks too, which is not the fee's to explain.
    const need = { fee: XLM / 100n, locks: XLM / 2n };
    expect(topUpQuote(MAINNET, { feeAccount: { balance: locked + XLM / 2n, locked, spendable: XLM / 2n }, wallet: 100n * XLM, need })).toMatchObject({ shortBy: 201n * XLM / 100n, forFee: null });
  });

  it('moves nothing, and says what is missing, when the wallet has too little', () => {
    const fee = 608n * XLM / 100n;
    expect(quote(2n * XLM, fee + TOP_UP_FEE, fee)).toMatchObject({ move: fee + TOP_UP_FEE, walletAfter: 0n });
    expect(quote(2n * XLM, fee + TOP_UP_FEE - 1n, fee)).toMatchObject({ move: 0n, shortBy: fee, feeAfter: 2n * XLM, walletAfter: fee + TOP_UP_FEE - 1n });
  });

  it('does so too when the fee account cannot even pay for the top-up', () => {
    expect(quote(TOP_UP_FEE, 100n * XLM)).toMatchObject({ move: 2n * XLM });
    expect(quote(TOP_UP_FEE - 1n, 100n * XLM)).toMatchObject({ move: 0n, shortBy: 2n * XLM - TOP_UP_FEE + 1n });
    expect(quote(-XLM, 100n * XLM)).toMatchObject({ move: 0n, shortBy: 3n * XLM, feeNow: 0n });
  });

  it('brings it to what the person chose to keep', () => {
    const feeAccount = { balance: locked + XLM, locked, spendable: XLM, keepSpendable: 10n * XLM };
    expect(topUpQuote(MAINNET, { feeAccount, wallet: 100n * XLM, need: null })).toMatchObject({ move: 9n * XLM + TOP_UP_FEE, feeAfter: 10n * XLM });
    expect(topUpQuote(MAINNET, { feeAccount, wallet: 5n * XLM, need: null })).toMatchObject({ move: 0n, shortBy: 9n * XLM });
  });

  it('goes by the network’s own amounts', () => {
    const network = { feeRules: { ...MAINNET.feeRules, keepSpendable: 20n * XLM, topUpFee: XLM / 10n } };
    expect(quote(9n * XLM, 5000n * XLM, null, network)).toMatchObject({ move: 111n * XLM / 10n });
    expect(quote(15n * XLM, 5000n * XLM, 30n * XLM, network)).toMatchObject({ move: 351n * XLM / 10n });
  });
});
