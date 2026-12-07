/**
 * Archived entries, on the network of contracts/scripts/archive-network.sh
 * (new persistent entries live 20 ledgers unless extended):
 *
 *   contracts/scripts/archive-network.sh up
 *   npm run test:archive
 *
 * A wallet left idle here has its instance and its recovery rule and signer
 * entries archived. Not archived within a test, because a contract extends
 * them and the network's maximum entry TTL cannot go below 61 days:
 * - the XLM balance (the Stellar asset contract extends it 30 days on every write);
 * - the index record (the recovery index extends it to the maximum when registered);
 * - rule 0 and its signer (the account's constructor reads rule 0 to check a
 *   permanent rule exists, and the library extends what it reads by 30 days).
 */
import { describe, expect, it } from 'vitest';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk/base';
import { bytesToHex, decodeContractAddress, encodeAccountAddress, scvBytes } from '@manatee/core';
import {
  type PreparedCall,
  contractInstanceLedgerKey,
  exportRecoveryCall,
  findWalletByRecoveryCode,
  lookupRecoveryIndex,
  prepareRecoveryTransfer,
  prepareSend,
  readContract,
  readTokenBalance,
  readWalletAccount,
  recoveryFeeSources,
  signInData,
  simulateReadDetailed,
  submitRecord,
  transferCall,
  withSignedEnvelope,
} from '../../src/index.ts';
import { cfg } from '../e2e/env.ts';
import { fees } from '../e2e/fees.ts';
import { type TestWallet, XLM, confirm, fundWallet, passkeyAuthorization, sendFromExchange, settledTestWallet, theExchange } from '../e2e/kit.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const balance = (a: string) => readTokenBalance(cfg, cfg.nativeToken, a);

/** A settled, funded wallet left idle until its instance and recovery rule entries are archived. */
async function idleWallet(): Promise<TestWallet> {
  const w = await settledTestWallet();
  await fundWallet(w.account, 20n * XLM);
  for (let i = 0; i < 120; i++) {
    const [instance, index, account] = await Promise.all([
      readContract(cfg, w.account),
      simulateReadDetailed(cfg, cfg.contracts.recoveryIndex, 'get', [scvBytes(w.recovery.lookup.publicKey)]),
      readWalletAccount(cfg, w.account),
    ]);
    void index;
    if (instance.state === 'archived' && account.state === 'archived' && account.value.archivedEntries.length >= 3) return w;
    await sleep(2000);
  }
  throw new Error('the wallet did not become archived');
}

function recordFee(kind: string, prepared: PreparedCall, charged: bigint) {
  fees.record(kind, charged, prepared);
  console.log(kind, { charged: charged.toString(), resourceFee: prepared.resourceFee.toString(), restore: prepared.restore && { entries: prepared.restore.entries, estimatedFee: prepared.restore.estimatedFee?.toString() } });
}

describe('archived entries', () => {
  it('are still read: getLedgerEntries returns them with liveUntilLedgerSeq 0, simulation returns their values', async () => {
    const w = await idleWallet();
    const raw = await cfg.rpc.getLedgerEntries([contractInstanceLedgerKey(w.account)]);
    const entry = raw.entries?.[0];
    expect(entry).toBeDefined();
    expect(entry!.liveUntilLedgerSeq).toBe(0);
    console.log('archived instance by getLedgerEntries', { liveUntilLedgerSeq: entry!.liveUntilLedgerSeq, lastModified: entry!.lastModifiedLedgerSeq, latest: raw.latestLedger });

    const contract = await readContract(cfg, w.account);
    expect(contract.state).toBe('archived');
    expect(contract.state === 'archived' && bytesToHex(contract.value.wasmHash!)).toBe(bytesToHex(cfg.accountWasmHash));

    const account = await readWalletAccount(cfg, w.account);
    if (account.state !== 'archived') throw new Error(account.state);
    expect(account.value.view.passkeys.map((p) => p.rule.name)).toEqual(['manatee#01']);
    expect(account.value.view.recoveryRules).toHaveLength(1);
    console.log('archived entries listed when reading the rules', account.value.archivedEntries.length);

    expect(await lookupRecoveryIndex(cfg, w.recovery.lookup.publicKey)).toBe(w.account);
    const index = await simulateReadDetailed(cfg, cfg.contracts.recoveryIndex, 'get', [scvBytes(w.recovery.lookup.publicKey)]);
    expect(index.archivedEntries).toEqual([]); // extended to the maximum by the index

    const bal = await simulateReadDetailed(cfg, cfg.nativeToken, 'balance', [{ type: 'address', value: { type: 'contract', contractId: decodeContractAddress(w.account) } }]);
    expect(bal.archivedEntries).toEqual([]); // the balance entry lives 30 days
  });

  it('a passkey signs in to an archived wallet and pays; the payment restores the entries', async () => {
    const w = await idleWallet();
    const data = await signInData(cfg, { contractId: decodeContractAddress(w.account), credentialId: w.passkey.keys.credentialId, feePublicKey: w.passkey.fee.publicKey });
    if (data.state !== 'ready') throw new Error(data.state);
    expect(data.archived).toBe(true);
    expect(data.rules.map((r) => r.rule.id)).toEqual([0]);
    expect(data.feeAccount.feeKeyIsSigner).toBe(true);

    const { authorization } = passkeyAuthorization(w);
    const to = Keypair.random().publicKey();
    const send = await prepareSend(cfg, { feePayer: w.feePayer, authorization, to, amount: 2n * XLM });
    if (!send.ok) throw new Error(send.check.problems.join());
    expect(send.prepared.restore?.entries).toBeGreaterThanOrEqual(1);
    expect(send.prepared.record.restoredEntries).toBe(send.prepared.restore?.entries);
    const done = await confirm(send.prepared.record, w.feePayer);
    recordFee('send XLM, passkey, from an archived wallet', send.prepared, done.feeCharged);
    expect(await balance(to)).toBe(2n * XLM);
    // The payment restored what it touched (the instance); the recovery rule, untouched, stays archived.
    expect((await readContract(cfg, w.account)).state).toBe('live');
    const after = await readWalletAccount(cfg, w.account);
    expect(after.state === 'missing' ? -1 : after.value.archivedEntries.length).toBe(2);
  });

  async function archivedAndFound() {
    const w = await idleWallet();
    const found = await findWalletByRecoveryCode(cfg, w.recovery.words);
    if (found.state !== 'found') throw new Error(found.state);
    expect(found.account).toBe(w.account);
    expect(found.archived).toBe(true);
    return { w, found };
  }

  it('recovers an archived wallet from 24 words, paid by its fee account', async () => {
    const { found } = await archivedAndFound();
    const sources = await recoveryFeeSources(cfg, found);
    expect(sources.walletFeeAccount.usable).toBe(true);
    const to = Keypair.random().publicKey();
    const all = await balance(found.account);
    const t = await prepareRecoveryTransfer(cfg, { found, feePayer: sources.walletFeeAccount.payer, to, amount: all });
    expect(t.restore?.entries).toBeGreaterThanOrEqual(3);
    recordFee('recovery: move all XLM out of an archived wallet (ML-DSA-87)', t, (await confirm(t.record, sources.walletFeeAccount.payer)).feeCharged);
    expect(await balance(to)).toBe(all);
    expect(await balance(found.account)).toBe(0n);
  });

  it('recovers an archived wallet from 24 words, paid by the backup signer’s own account', async () => {
    const { found } = await archivedAndFound();
    const own = encodeAccountAddress(found.keys.backup.publicKey);
    await sendFromExchange(own, 3n * XLM);
    const sources = await recoveryFeeSources(cfg, found);
    expect(sources.ownAccount.usable).toBe(true);
    const to = Keypair.random().publicKey();
    const t = await prepareRecoveryTransfer(cfg, { found, feePayer: sources.ownAccount.payer, to, amount: 5n * XLM });
    expect(t.restore?.entries).toBeGreaterThanOrEqual(3);
    await confirm(t.record, sources.ownAccount.payer);
    expect(await balance(to)).toBe(5n * XLM);
  });

  it('recovers an archived wallet from 24 words, exported for someone else to sign and submit', async () => {
    const { found } = await archivedAndFound();
    const ex = await theExchange();
    const to = Keypair.random().publicKey();
    const exported = await exportRecoveryCall(cfg, { found, source: ex.keypair.publicKey(), call: transferCall(cfg.nativeToken, found.account, to, 4n * XLM) });
    expect(exported.restore?.entries).toBeGreaterThanOrEqual(3);
    const tx = TransactionBuilder.fromXDR(exported.record.envelope, cfg.networkPassphrase);
    tx.sign(ex.keypair);
    const { outcome } = await submitRecord(cfg, withSignedEnvelope(exported.record, tx.toEnvelope().toXDR('base64')));
    expect(outcome.status).toBe('confirmed');
    expect(await balance(to)).toBe(4n * XLM);
  });
});
