/**
 * What a transaction may cost, whatever the RPC says: a hard limit on the
 * total fee (1 XLM for a call unless a person confirmed a higher one, 2 XLM
 * for creation), no contract code restored, no separate restore, the
 * inclusion fee from recent fees within 100 stroops and 0.1 XLM, and a fee
 * too low raised within the same limits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Address, xdr } from '@stellar/stellar-sdk/base';
import {
  ArchivedEntriesError,
  type CreationPlan,
  FeeTooHighError,
  SharedCodeArchivedError,
  confirmedFeeLimit,
  expectedFee,
  inclusionFee,
  prepareContractCall,
  prepareDeployment,
  sendRecord,
  submitRecord,
} from '../../src/index.ts';
import { type FakeChain, fakeChain, fundedFeePayer, randomContract, refusal, simResult } from './fake-chain.ts';

const XLM = 10_000_000n;

function setup() {
  const chain = fakeChain();
  const feePayer = fundedFeePayer(chain);
  const call = { contract: randomContract(), fn: 'f', args: [] };
  return { chain, feePayer, call };
}

const codeKey = (contract: string) =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(Address.fromString(contract).toBuffer()) })).toXDR('base64');

describe('fee limits', () => {
  it('refuses a call that would cost more than 1 XLM, with the amount', async () => {
    const { chain, feePayer, call } = setup();
    chain.simulate = () => simResult({ resourceFee: 5n * XLM });
    const e = await prepareContractCall(chain.cfg, { feePayer, call, label: 't' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FeeTooHighError);
    expect((e as FeeTooHighError).fee).toBe(5n * XLM + 100n);
    expect((e as FeeTooHighError).limit).toBe(XLM);
  });

  it('takes a higher limit the person agreed to', async () => {
    const { chain, feePayer, call } = setup();
    chain.simulate = () => simResult({ resourceFee: 5n * XLM });
    const prepared = await prepareContractCall(chain.cfg, { feePayer, call, label: 't', maxFee: 6n * XLM });
    expect(prepared.record.maxFee).toBe(String(6n * XLM));
  });

  it('expects a quarter more than the first simulation, and the inclusion fee', async () => {
    expect(await expectedFee(setup().chain.cfg, 4000n)).toBe(5100n);
  });

  it('allows 1 XLM over what a person was shown', () => {
    const { cfg } = setup().chain;
    expect([0n, 6n * XLM].map((shown) => confirmedFeeLimit(cfg, shown))).toEqual([XLM, 7n * XLM]);
    expect(confirmedFeeLimit({ ...cfg, feeLimits: { call: 5n * XLM } }, XLM)).toBe(6n * XLM);
  });

  it('follows the configured limits', async () => {
    const { chain, feePayer, call } = setup();
    const cfg = { ...chain.cfg, feeLimits: { call: XLM / 1000n } };
    await expect(prepareContractCall(cfg, { feePayer, call, label: 't' })).rejects.toBeInstanceOf(FeeTooHighError);
  });

  it('lets creation cost up to 2 XLM and no more', async () => {
    const { chain, feePayer } = setup();
    const plan = { deployArgs: [], account: randomContract() } as unknown as CreationPlan;
    chain.simulate = () => simResult({ resourceFee: 15n * XLM / 10n });
    await prepareDeployment(chain.cfg, plan, feePayer);
    chain.simulate = () => simResult({ resourceFee: 25n * XLM / 10n });
    await expect(prepareDeployment(chain.cfg, plan, feePayer)).rejects.toBeInstanceOf(FeeTooHighError);
  });

  it('never restores contract code', async () => {
    const { chain, feePayer, call } = setup();
    chain.simulate = () => simResult({ readWrite: [codeKey(randomContract())], archived: [0] });
    await expect(prepareContractCall(chain.cfg, { feePayer, call, label: 't' })).rejects.toBeInstanceOf(SharedCodeArchivedError);
  });

  it('refuses a separate restore and submits nothing', async () => {
    const { chain, feePayer, call } = setup();
    chain.simulate = () => ({ latestLedger: 1000, restorePreamble: { minResourceFee: '1000', transactionData: simResult({}).transactionData } });
    await expect(prepareContractCall(chain.cfg, { feePayer, call, label: 't' })).rejects.toBeInstanceOf(ArchivedEntriesError);
    expect(chain.calls).not.toContain('sendTransaction');
  });

  it('runs the second simulation with authorisation enforced', async () => {
    const { chain, feePayer, call } = setup();
    await prepareContractCall(chain.cfg, { feePayer, call, label: 't' });
    expect(chain.authModes).toEqual([undefined, 'enforce']);
  });
});

describe('inclusion fee', () => {
  const stats = (p90: string) => ({
    sorobanInclusionFee: { p50: '100', p70: '100', p90, max: p90 },
    inclusionFee: { p50: '100', p70: '100', p90, max: p90 },
    latestLedger: 1000,
  });

  it('offers what recent transactions paid, between 100 stroops and 0.1 XLM', async () => {
    for (const [answer, fee] of [
      [stats('5000'), '5000'],
      [stats('900000000'), '1000000'],
      [stats('7'), '100'],
      [{ nonsense: true }, '100'],
    ] as const) {
      const { chain, feePayer, call } = setup();
      chain.feeStats = () => answer;
      expect((await prepareContractCall(chain.cfg, { feePayer, call, label: 't' })).record.inclusionFee).toBe(fee);
    }
  });

  describe('asked for again and again', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const soroban = { soroban: true, operations: 1 };
    const asked = (chain: FakeChain) => chain.calls.filter((method) => method === 'getFeeStats').length;

    it('asks the network once in 15 seconds, for calls at the same time and for both kinds of transaction', async () => {
      const { chain } = setup();
      chain.feeStats = () => ({ ...stats('5000'), inclusionFee: stats('300').inclusionFee });
      expect(await Promise.all([inclusionFee(chain.cfg, soroban), inclusionFee(chain.cfg, { soroban: false, operations: 1 })])).toEqual([5000n, 300n]);
      chain.feeStats = () => stats('6000');
      vi.advanceTimersByTime(14_999);
      expect(await inclusionFee(chain.cfg, soroban)).toBe(5000n);
      expect(asked(chain)).toBe(1);
      vi.advanceTimersByTime(1);
      expect(await inclusionFee(chain.cfg, soroban)).toBe(6000n);
      expect(asked(chain)).toBe(2);
    });

    it('asks again at once after no answer, of another RPC, and when told to', async () => {
      const { chain } = setup();
      chain.feeStats = () => ({ nonsense: true });
      expect(await inclusionFee(chain.cfg, soroban)).toBe(100n);
      chain.feeStats = () => stats('5000');
      expect(await inclusionFee(chain.cfg, soroban)).toBe(5000n);
      const other = setup().chain;
      other.feeStats = () => stats('7000');
      expect(await inclusionFee(other.cfg, soroban)).toBe(7000n);
      chain.feeStats = () => stats('6000');
      expect(await inclusionFee(chain.cfg, { ...soroban, fresh: true })).toBe(6000n);
      expect(await inclusionFee(chain.cfg, soroban)).toBe(6000n);
    });
  });

  it('goes by the fees of the moment after a refusal, not by those it was built with', async () => {
    const { chain, feePayer, call } = setup();
    chain.feeStats = () => stats('100');
    const { record } = await prepareContractCall(chain.cfg, { feePayer, call, label: 't' });
    chain.feeStats = () => stats('5000');
    chain.send = () => (chain.sent.length === 1 ? { status: 'ERROR', hash: '00', latestLedger: chain.latest, errorResultXdr: refusal('txInsufficientFee') } : { status: 'PENDING', hash: '00', latestLedger: chain.latest });
    expect(await sendRecord(chain.cfg, record, { feePayer })).toMatchObject({ status: 'accepted', record: { inclusionFee: '5000' } });
  });

  it('raises a fee too low with the same sequence number, keeps both hashes, and stops at the limit', async () => {
    const { chain, feePayer, call } = setup();
    const prepared = await prepareContractCall(chain.cfg, { feePayer, call, label: 't' });
    chain.send = () => ({ status: 'ERROR', hash: '00', latestLedger: chain.latest, errorResultXdr: refusal('txInsufficientFee') });
    const rebuilt: string[] = [];
    const { outcome, record } = await submitRecord(chain.cfg, prepared.record, {
      feePayer,
      pollIntervalMs: 1,
      onRecord: (r) => void rebuilt.push(r.inclusionFee),
    });
    expect(outcome.status).toBe('failed');
    expect(rebuilt).toEqual(['200', '400', '800']);
    expect(record.sequence).toBe(prepared.record.sequence);
    expect(record.supersedes).toHaveLength(3);
    expect(record.supersedes?.[0]).toBe(prepared.record.hash);
  });
});
