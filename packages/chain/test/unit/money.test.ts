import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk/base';
import { type ClassicAccount, FEE_RULES, feeAccountStatus, prepareTopUp, readClassicAccount, signerChangeOps, softwareFeePayer, stroopsToAmount } from '../../src/index.ts';
import { type FakeAccount, fakeChain, randomContract } from './fake-chain.ts';

const XLM = 10_000_000n;
const account = (balance: bigint, subEntries: number): ClassicAccount => {
  const locked = BigInt(2 + subEntries) * 5_000_000n;
  return {
    address: 'G',
    balance,
    sequence: 1n,
    numSubEntries: subEntries,
    masterWeight: 1,
    thresholds: { low: 0, medium: 0, high: 0 },
    signers: [],
    otherSignerCount: 0,
    sellingLiabilities: 0n,
    locked,
    spendable: balance > locked ? balance - locked : 0n,
  };
};

describe('fee account rules', () => {
  it('keeps locked + 2 XLM and moves more than 0.1 XLM above it', () => {
    const s = feeAccountStatus(account(5n * XLM, 1));
    expect(s.locked).toBe(15n * XLM / 10n);
    expect(s.keep).toBe(35n * XLM / 10n);
    expect(s.excess).toBe(15n * XLM / 10n);
    expect(s.shouldMoveExcess).toBe(true);
    expect(feeAccountStatus(account(35n * XLM / 10n + FEE_RULES.moveThreshold, 1)).shouldMoveExcess).toBe(false);
    expect(feeAccountStatus(account(35n * XLM / 10n + FEE_RULES.moveThreshold + 1n, 1)).shouldMoveExcess).toBe(true);
  });

  it('tops up below 1 XLM spendable, back to 2', () => {
    const s = feeAccountStatus(account(2n * XLM + XLM / 2n - 1n, 1)); // spendable 0.9999999
    expect(s.needsTopUp).toBe(true);
    expect(s.topUpAmount).toBe(XLM + 1n);
    expect(feeAccountStatus(account(25n * XLM / 10n, 1)).needsTopUp).toBe(false);
    expect(feeAccountStatus(account(25n * XLM / 10n, 2)).spendable).toBe(XLM / 2n);
  });

  it('formats stroops as amounts and removes signers before adding', () => {
    expect(stroopsToAmount(1n)).toBe('0.0000001');
    expect(stroopsToAmount(15n * XLM)).toBe('15.0000000');
    const pk = (b: number) => new Uint8Array(32).fill(b);
    const ops = signerChangeOps({ add: [pk(1)], remove: [pk(2)], masterWeight: 0 });
    expect(ops).toHaveLength(3);
  });
});

describe('nativeTokenAddress', () => {
  it('is the native token of the local network', async () => {
    const { nativeTokenAddress } = await import('../../src/index.ts');
    expect(nativeTokenAddress('Standalone Network ; February 2017')).toBe('CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4');
    expect(nativeTokenAddress('Test SDF Network ; September 2015')).toBe('CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC');
  });
});

describe('what an RPC says about the fee account', () => {
  const setup = (a: Partial<FakeAccount>) => {
    const chain = fakeChain();
    const fee = Keypair.random();
    chain.accounts.set(fee.publicKey(), { balance: 10n * XLM, sequence: 1n, ...a });
    return { chain, address: fee.publicKey(), payer: softwareFeePayer(fee.publicKey(), new Uint8Array(fee.rawSecretKey())) };
  };

  it('refuses a negative balance or liability, and never counts fewer than zero reserves', async () => {
    const neg = setup({ balance: -1n });
    await expect(readClassicAccount(neg.chain.cfg, neg.address)).rejects.toThrow(/negative/);
    const sell = setup({ selling: -5n * XLM });
    await expect(readClassicAccount(sell.chain.cfg, sell.address)).rejects.toThrow(/negative/);
    const sponsored = setup({ sponsored: 50 });
    const r = await readClassicAccount(sponsored.chain.cfg, sponsored.address);
    expect(r.state === 'live' && r.value.locked).toBe(0n);
  });

  it('caps a top-up whose amount the account decided at 10 XLM by default', async () => {
    const s = setup({ balance: 2n * XLM, selling: 500n * XLM });
    let signed = 0;
    const authorization = { account: randomContract(), ruleId: 0, sign: async () => (signed++, []) };
    await expect(prepareTopUp(s.chain.cfg, { feePayer: s.payer, authorization })).rejects.toThrow(/top-up/);
    expect(signed).toBe(0);
  });
});
