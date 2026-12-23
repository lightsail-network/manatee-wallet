import { describe, expect, it } from 'vitest';
import { Keypair, Operation, Asset } from '@stellar/stellar-sdk/base';
import { muxAddress } from '@manatee/core';
import {
  checkRecord,
  feeAccountStatus,
  feeRules,
  prepareClassic,
  prepareMoveExcess,
  prepareSend,
  prepareTopUp,
  readClassicAccount,
  readTokenBalance,
  stroopsToAmount,
  submitRecord,
  batchCall,
  completeContractCall,
  passkeySignature,
  recordContractCall,
  transferCall,
} from '../../src/index.ts';
import { renameRuleOps } from '@manatee/core';
import { cfg } from './env.ts';
import { fees } from './fees.ts';
import { XLM, confirm, fundWallet, passkeyAuthorization, sendFromExchange, settledTestWallet, theExchange } from './kit.ts';

const balance = (address: string) => readTokenBalance(cfg, cfg.nativeToken, address);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('a call in two halves: recorded before the tap, signed after it', () => {
  it('sends with the digest recorded first, and renames through a batch the same way', async () => {
    const w = await settledTestWallet();
    await fundWallet(w.account, 20n * XLM);
    const ex = await theExchange();
    const before = await balance(ex.keypair.publicKey());
    const unsigned = await recordContractCall(cfg, {
      source: w.plan.feeAccount,
      call: transferCall(cfg.nativeToken, w.account, ex.keypair.publicKey(), 3n * XLM),
      account: w.account,
      ruleId: 0,
    });
    expect(unsigned.digest).toHaveLength(32);
    expect(unsigned.expiresAt - (await cfg.rpc.getLatestLedger()).sequence).toBeGreaterThan(110);
    // The passkey signs the digest; the rest happens after.
    const signature = passkeySignature(w.passkey.signer, w.passkey.authenticator.assert(unsigned.digest));
    const prepared = await completeContractCall(cfg, unsigned, [signature], { feePayer: w.feePayer, label: 'send' });
    expect(prepared.record.authExpirationLedger).toBe(unsigned.expiresAt);
    await confirm(prepared.record, w.feePayer);
    expect(await balance(ex.keypair.publicKey())).toBe(before + 3n * XLM);

    const rename = await recordContractCall(cfg, { source: w.plan.feeAccount, call: batchCall(w.account, renameRuleOps(0, 'phone'), 0), account: w.account, ruleId: 0 });
    const renamed = await completeContractCall(cfg, rename, [passkeySignature(w.passkey.signer, w.passkey.authenticator.assert(rename.digest))], { feePayer: w.feePayer, label: 'rename' });
    await confirm(renamed.record, w.feePayer);
  });
});

describe('sending', () => {
  it('sends to G, M, C and W addresses, and to a new G with 1 XLM', async () => {
    const w = await settledTestWallet();
    await fundWallet(w.account, 100n * XLM);
    const other = await settledTestWallet();
    const ex = await theExchange();
    const { authorization } = passkeyAuthorization(w);
    const fresh = Keypair.random().publicKey();
    const targets: [string, string, string][] = [
      ['G', ex.keypair.publicKey(), ex.keypair.publicKey()],
      ['M', muxAddress(ex.keypair.publicKey(), 42n), ex.keypair.publicKey()],
      ['C', other.account, other.account],
      ['W', muxAddress(other.account, 7n), other.account],
      ['new G', fresh, fresh],
    ];
    for (const [kind, to, holder] of targets) {
      const before = kind === 'new G' ? 0n : await balance(holder);
      const p = await prepareSend(cfg, { feePayer: w.feePayer, authorization, to, amount: XLM, token: cfg.nativeToken });
      if (!p.ok) throw new Error(`${kind}: ${p.check.problems.join(', ')}`);
      expect(p.check.contractDestination).toBe(kind === 'C' || kind === 'W');
      const done = await confirm(p.prepared.record, w.feePayer);
      fees.record(`send XLM to ${kind}, passkey`, done.feeCharged, p.prepared);
      expect(await balance(holder), kind).toBe(before + XLM);
    }
    expect((await readClassicAccount(cfg, fresh)).state).toBe('live');
  });

  it('refuses before signing: a new G with less than 1 XLM, too little balance, a bad address', async () => {
    const w = await settledTestWallet();
    const { authorization, counter } = passkeyAuthorization(w);
    const wallet = await balance(w.account);
    const fresh = Keypair.random().publicKey();
    const cases: [string, bigint, string][] = [
      [fresh, XLM - 1n, 'new-account-minimum'],
      [(await theExchange()).keypair.publicKey(), wallet + 1n, 'insufficient-balance'],
      ['GABC', XLM, 'invalid-destination'],
      [w.account, XLM, 'to-self'],
      [fresh, 0n, 'non-positive-amount'],
    ];
    for (const [to, amount, problem] of cases) {
      const p = await prepareSend(cfg, { feePayer: w.feePayer, authorization, to, amount });
      expect(p.ok).toBe(false);
      expect(p.check.problems).toContain(problem);
    }
    expect(counter.calls).toBe(0);
  });

  it('does not pay twice when a payment is resubmitted, and survives a taken sequence number', async () => {
    const w = await settledTestWallet();
    await fundWallet(w.account, 10n * XLM);
    const ex = await theExchange();
    const { authorization, counter } = passkeyAuthorization(w);
    const to = ex.keypair.publicKey();

    const p = await prepareSend(cfg, { feePayer: w.feePayer, authorization, to, amount: XLM });
    if (!p.ok) throw new Error('refused');
    const before = await balance(to);
    await confirm(p.prepared.record, w.feePayer);
    const again = await submitRecord(cfg, p.prepared.record, { feePayer: w.feePayer });
    expect(again.outcome.status).toBe('confirmed');
    expect(await balance(to)).toBe(before + XLM);

    // The fee account's next transaction takes the sequence number of a prepared payment.
    const q = await prepareSend(cfg, { feePayer: w.feePayer, authorization, to, amount: XLM });
    if (!q.ok) throw new Error('refused');
    const other = await prepareClassic(cfg, { feePayer: w.feePayer, operations: [Operation.setOptions({ homeDomain: 'x.example' })], label: 'other' });
    expect(other.sequence).toBe(q.prepared.record.sequence);
    await confirm(other, w.feePayer);
    const rebuilt: string[] = [];
    const r = await submitRecord(cfg, q.prepared.record, { feePayer: w.feePayer, onRecord: (rec) => void rebuilt.push(rec.hash) });
    expect(r.outcome.status).toBe('confirmed');
    expect(rebuilt).toHaveLength(1);
    expect(r.record.hash).not.toBe(q.prepared.record.hash);
    expect(await balance(to)).toBe(before + 2n * XLM);
    // Resubmitting the original record cannot pay again: its authorisation is spent. Seeing the nonce used, it
    // sends nothing more: no rebuilt envelope bound to fail, only a wait for the original.
    const stale = await submitRecord(cfg, q.prepared.record, { feePayer: w.feePayer, maxWaitMs: 10_000 });
    expect(stale.outcome.status).toBe('no-answer');
    expect(stale.record.hash).toBe(q.prepared.record.hash);
    expect(await balance(to)).toBe(before + 2n * XLM);
    expect(counter.calls).toBe(2);
  });

  it('reports an expired authorisation', async () => {
    const w = await settledTestWallet();
    await fundWallet(w.account, 2n * XLM);
    const { authorization } = passkeyAuthorization(w);
    const p = await prepareSend(cfg, { feePayer: w.feePayer, authorization, to: (await theExchange()).keypair.publicKey(), amount: XLM, validForLedgers: 2 });
    if (!p.ok) throw new Error('refused');
    for (let i = 0; i < 30; i++) {
      if ((await cfg.rpc.getLatestLedger()).sequence > p.prepared.record.maxLedger) break;
      await sleep(500);
    }
    expect((await checkRecord(cfg, p.prepared.record)).status).toBe('expired');
    expect((await submitRecord(cfg, p.prepared.record, { feePayer: w.feePayer })).outcome.status).toBe('expired');
  });

  it('tops up a low fee balance from the wallet, and moves excess in', async () => {
    const w = await settledTestWallet();
    await fundWallet(w.account, 5n * XLM);
    const ex = await theExchange();
    // Spend the fee account down to 0.5 XLM spendable.
    const fee = await readClassicAccount(cfg, w.plan.feeAccount);
    if (fee.state !== 'live') throw new Error('no fee account');
    const drain = fee.value.spendable - XLM / 2n - 100n;
    await confirm(
      await prepareClassic(cfg, {
        feePayer: w.feePayer,
        operations: [Operation.payment({ destination: ex.keypair.publicKey(), asset: Asset.native(), amount: stroopsToAmount(drain) })],
        label: 'drain',
      }),
      w.feePayer,
    );
    const low = await readClassicAccount(cfg, w.plan.feeAccount);
    if (low.state !== 'live') throw new Error('no fee account');
    const { needsTopUp, topUpAmount } = feeAccountStatus(cfg, low.value);
    expect(needsTopUp).toBe(true);

    const { authorization } = passkeyAuthorization(w);
    const top = await prepareTopUp(cfg, { feePayer: w.feePayer, authorization, amount: topUpAmount + feeRules(cfg).topUpFee });
    fees.record('top up the fee account, passkey', (await confirm(top.record, w.feePayer)).feeCharged, top);
    const after = await readClassicAccount(cfg, w.plan.feeAccount);
    if (after.state !== 'live') throw new Error('no fee account');
    const status = feeAccountStatus(cfg, after.value);
    expect(status.needsTopUp).toBe(false);
    expect(status.spendable).toBeGreaterThanOrEqual(2n * XLM);
    expect(status.shouldMoveExcess).toBe(false);

    // Someone pays 2 XLM to the fee address: it is moved into the wallet.
    await sendFromExchange(w.plan.feeAccount, 2n * XLM, false);
    const before = await balance(w.account);
    const move = await prepareMoveExcess(cfg, { feePayer: w.feePayer, wallet: w.account });
    if (move === null) throw new Error('nothing to move');
    await confirm(move.record, w.feePayer);
    const settled = await readClassicAccount(cfg, w.plan.feeAccount);
    if (settled.state !== 'live') throw new Error('no fee account');
    // The fee charged is a little below the maximum the transaction offered, so it ends a little above keep.
    const st = feeAccountStatus(cfg, settled.value);
    expect(st.balance - st.keep).toBeGreaterThanOrEqual(0n);
    expect(st.balance - st.keep).toBeLessThan(XLM / 100n);
    expect(await balance(w.account)).toBeGreaterThan(before + XLM);
  });
});
