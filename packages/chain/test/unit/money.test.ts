import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk/base';
import { type ClassicAccount, DEFAULT_FEE_LIMITS, DEFAULT_FEE_RULES, KEEP_CHOICES, feeAccountStatus, feeLimits, feeRules, keepOp, prepareMoveExcess, readBalances, readClassicAccount, signerChangeOps, softwareFeePayer, stroopsToAmount } from '../../src/index.ts';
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

const { cfg } = fakeChain();

describe('fee account rules', () => {
  it('keeps locked + 2 XLM and moves more than 0.1 XLM above it', () => {
    const s = feeAccountStatus(cfg, account(5n * XLM, 1));
    expect(s.locked).toBe(15n * XLM / 10n);
    expect(s.keep).toBe(35n * XLM / 10n);
    expect(s.excess).toBe(15n * XLM / 10n);
    expect(s.shouldMoveExcess).toBe(true);
    expect(feeAccountStatus(cfg, account(35n * XLM / 10n + DEFAULT_FEE_RULES.moveThreshold, 1)).shouldMoveExcess).toBe(false);
    expect(feeAccountStatus(cfg, account(35n * XLM / 10n + DEFAULT_FEE_RULES.moveThreshold + 1n, 1)).shouldMoveExcess).toBe(true);
  });

  it('tops up below 1 XLM spendable, back to 2', () => {
    const s = feeAccountStatus(cfg, account(2n * XLM + XLM / 2n - 1n, 1)); // spendable 0.9999999
    expect(s.needsTopUp).toBe(true);
    expect(s.topUpAmount).toBe(XLM + 1n);
    expect(feeAccountStatus(cfg, account(25n * XLM / 10n, 1)).needsTopUp).toBe(false);
    expect(feeAccountStatus(cfg, account(25n * XLM / 10n, 2)).spendable).toBe(XLM / 2n);
  });

  it('formats stroops as amounts and removes signers before adding', () => {
    expect(stroopsToAmount(1n)).toBe('0.0000001');
    expect(stroopsToAmount(15n * XLM)).toBe('15.0000000');
    const pk = (b: number) => new Uint8Array(32).fill(b);
    const ops = signerChangeOps({ add: [pk(1)], remove: [pk(2)], masterWeight: 0 });
    expect(ops).toHaveLength(3);
  });
});

describe('amounts by configuration', () => {
  it('are these by default', () => {
    expect(feeLimits(cfg)).toEqual({ call: XLM, creation: 2n * XLM, inclusion: XLM / 10n });
    expect(feeRules(cfg)).toEqual({
      keepSpendable: 2n * XLM,
      moveThreshold: XLM / 10n,
      lowSpendable: XLM,
      topUpFee: XLM / 50n,
      activationMinimum: 5n * XLM,
      recoveryMinSpendable: XLM / 20n,
    });
    expect([feeLimits(cfg), feeRules(cfg)]).toEqual([DEFAULT_FEE_LIMITS, DEFAULT_FEE_RULES]);
  });

  it('are the configuration’s where it has any: the fee account keeps, is topped up and moves by them', async () => {
    const own = { keepSpendable: 20n * XLM, moveThreshold: XLM / 2n, lowSpendable: 10n * XLM };
    const chain = fakeChain({ feeLimits: { call: 5n * XLM }, feeRules: own });
    expect(feeLimits(chain.cfg)).toEqual({ ...DEFAULT_FEE_LIMITS, call: 5n * XLM });
    expect(feeRules(chain.cfg)).toEqual({ ...DEFAULT_FEE_RULES, ...own });
    const s = feeAccountStatus(chain.cfg, account(50n * XLM, 1));
    expect(s.keep).toBe(215n * XLM / 10n);
    expect(s.shouldMoveExcess).toBe(true);
    // More than enough for the default ones; too little here.
    const low = feeAccountStatus(chain.cfg, account(5n * XLM, 1));
    expect([low.shouldMoveExcess, low.needsTopUp, low.topUpAmount]).toEqual([false, true, 165n * XLM / 10n]);
    const fee = Keypair.random();
    // 0.4 XLM over what it keeps (1 locked, 20 spendable): under the threshold, so it stays.
    chain.accounts.set(fee.publicKey(), { balance: 214n * XLM / 10n, sequence: 1n });
    const feePayer = softwareFeePayer(fee.publicKey(), new Uint8Array(fee.rawSecretKey()));
    expect(await prepareMoveExcess(chain.cfg, { feePayer, wallet: randomContract() })).toBeNull();
    expect(chain.calls).not.toContain('simulateTransaction');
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
    return { chain, address: fee.publicKey() };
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
});

describe('what a person has the fee account keep', () => {
  const setup = (keep?: string) => {
    const chain = fakeChain();
    const fee = Keypair.random();
    chain.accounts.set(fee.publicKey(), { balance: 115n * XLM / 10n, sequence: 1n, numSubEntries: 1, ...(keep === undefined ? {} : { keep }) });
    return { chain, fee };
  };
  const read = async (keep?: string) => {
    const { chain, fee } = setup(keep);
    const one = await readClassicAccount(chain.cfg, fee.publicKey());
    const { account } = await readBalances(chain.cfg, { holder: randomContract(), tokens: [], account: fee.publicKey() });
    expect(account).toEqual(one);
    if (one.state !== 'live') throw new Error('no account');
    return feeAccountStatus(chain.cfg, one.value).keep - one.value.locked;
  };

  it('is read with the account; anything but a choice is the network’s amount', async () => {
    for (const choice of KEEP_CHOICES) expect(await read(String(choice / XLM))).toBe(choice);
    for (const other of [undefined, '', '0', '1', '010', '10.0', ' 10', '50', '-5', '1e1']) expect(await read(other)).toBe(2n * XLM);
  });

  it('stays when the excess moves', async () => {
    const { chain, fee } = setup('10');
    const move = () => prepareMoveExcess(chain.cfg, { feePayer: softwareFeePayer(fee.publicKey(), new Uint8Array(fee.rawSecretKey())), wallet: randomContract() });
    // 1.5 locked and 10 to keep: nothing over. Without the choice, 8 XLM would go.
    expect(await move()).toBeNull();
    chain.accounts.set(fee.publicKey(), { balance: 115n * XLM / 10n, sequence: 1n, numSubEntries: 1 });
    expect(await move()).not.toBeNull();
  });

  it('is written as SEP-18 names it, removed for the network’s amount, and bounded', () => {
    const text = (op: ReturnType<typeof keepOp>) => new TextDecoder('latin1').decode(op.toXDR() as unknown as Uint8Array);
    expect(text(keepOp(10n * XLM))).toContain('app.manateewallet_com.fee_balance');
    expect(text(keepOp(10n * XLM))).toContain('10');
    expect(text(keepOp(null))).not.toContain('10');
    expect(() => keepOp(50n * XLM)).toThrow(RangeError);
  });
});
