import { describe, expect, it, vi } from 'vitest';
import { muxAddress } from '@manatee/core';
import { Keypair, Transaction, TransactionBuilder, xdr } from '@stellar/stellar-sdk/base';
import { paymentMemoError, paymentOp, prepareClassic, readMemoRequired, rebuildRecord, softwareFeePayer, validPaymentMemo } from '../../src/index.ts';
import { fakeChain } from './fake-chain.ts';

describe('SEP-29 memo requirement', () => {
  const account = Keypair.random();
  const keyData = { accountId: account.xdrAccountId(), dataName: 'config.memo_required' };
  const key = xdr.LedgerKey.data(new xdr.LedgerKeyData(keyData)).toXDR('base64');
  function entry(bytes: number[], dataName = keyData.dataName) {
    const data = new xdr.DataEntry({ ...keyData, dataName, dataValue: Uint8Array.from(bytes), ext: xdr.DataEntryExt.v0() });
    return { key, xdr: xdr.LedgerEntryData.data(data).toXDR('base64'), lastModifiedLedgerSeq: 1 };
  }

  it('queries only the exact data key and needs a single ASCII 1', async () => {
    const { cfg } = fakeChain();
    const read = vi.spyOn(cfg.rpc, 'getLedgerEntries');
    for (const [bytes, expected] of [
      [[49], true], [[1], false], [[48], false], [[49, 0], false], [[], false],
    ] satisfies [number[], boolean][]) {
      read.mockResolvedValueOnce({ latestLedger: 2, entries: [entry(bytes)] });
      expect(await readMemoRequired(cfg, account.publicKey())).toBe(expected);
      expect(read).toHaveBeenLastCalledWith([key]);
    }
    read.mockResolvedValueOnce({ latestLedger: 2, entries: null });
    expect(await readMemoRequired(cfg, account.publicKey())).toBe(false);
    read.mockResolvedValueOnce({ latestLedger: 2, entries: [entry([49], 'other')] });
    await expect(readMemoRequired(cfg, account.publicKey())).rejects.toThrow(/memo requirement/);
  });

  it('skips a multiplexed destination even when its underlying account declares a memo', async () => {
    const { cfg } = fakeChain();
    const read = vi.spyOn(cfg.rpc, 'getLedgerEntries').mockResolvedValue({ latestLedger: 2, entries: [entry([49])] });
    expect(await readMemoRequired(cfg, muxAddress(account.publicKey(), 7n))).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('classic payment memos', () => {
  it.each([
    ['', 'none'], ['0', 'id'], ['18446744073709551615', 'id'], ['00123', 'text'], ['海牛🐾', 'text'],
  ])('keeps "%s" on the signed envelope and a higher-fee replacement', async (memo, type) => {
    const chain = fakeChain();
    const key = Keypair.random();
    chain.accounts.set(key.publicKey(), { balance: 100_000_000n, sequence: 10n });
    const feePayer = softwareFeePayer(key.publicKey(), new Uint8Array(key.rawSecretKey()));
    const op = paymentOp(Keypair.random().publicKey(), 10_000_000n);
    const first = await prepareClassic(chain.cfg, { feePayer, operations: [op], label: 'relay', memo });
    const next = await rebuildRecord(chain.cfg, first, 11n, feePayer, { inclusionFee: 500n });
    for (const record of [first, next]) {
      const tx = TransactionBuilder.fromXDR(record.envelope, record.networkPassphrase);
      if (!(tx instanceof Transaction)) throw new Error('not a transaction');
      expect(tx.memo.type).toBe(type);
      if (type === 'text') expect(new TextDecoder().decode(tx.memo.value as Uint8Array)).toBe(memo);
      if (type === 'id') expect(tx.memo.value).toBe(memo);
    }
  });

  it('checks UTF-8 bytes and unsigned IDs before signing', () => {
    expect(validPaymentMemo('🦭'.repeat(7))).toBe(true);
    expect(validPaymentMemo('🦭'.repeat(7) + 'x')).toBe(false);
    expect(validPaymentMemo('18446744073709551616')).toBe(false);
  });

  it('reports the text boundary separately from an oversized ID', () => {
    expect(paymentMemoError('海'.repeat(9) + 'a')).toBeNull();
    expect(paymentMemoError('a'.repeat(25) + '🙂')).toEqual({ reason: 'too-long', end: 25 });
    expect(paymentMemoError('🙂'.repeat(8))).toEqual({ reason: 'too-long', end: 14 });
    expect(paymentMemoError('0'.repeat(28))).toBeNull();
    expect(paymentMemoError('0'.repeat(29))).toEqual({ reason: 'too-long', end: 28 });
    expect(paymentMemoError('18446744073709551615')).toBeNull();
    expect(paymentMemoError('18446744073709551616')).toEqual({ reason: 'id-too-large' });
  });
});
