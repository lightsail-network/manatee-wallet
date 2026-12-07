/**
 * The recovery code's ML-DSA public key reaches the RPC only inside a real
 * transaction the code signs: not during creation, not while looking the
 * wallet up, not during a replacement. Every request body the tests' RPC
 * client sends is searched for the key's bytes (in any base64 or hex value).
 */
import { describe, expect, it } from 'vitest';
import { base64Decode, bytesToHex, selfCheckRecoveryCode } from '@manatee/core';
import {
  checkRecoveryRule,
  feeSignerHousekeeping,
  findWalletByRecoveryCode,
  prepareAddBackupSigner,
  prepareDeployment,
  prepareFeeSignerChange,
  prepareMoveExcess,
  prepareRecoveryTransfer,
  prepareReplaceRecovery,
  readClassicAccount,
  readWalletAccount,
  recoveryFeeSources,
  runPresignedChecks,
  verifyCreation,
} from '../../src/index.ts';
import { cfg, requestLog } from './env.ts';
import { XLM, confirm, fundWallet, newRecoveryCode, passkeyAuthorization, planTestWallet, sendFromExchange, theExchange } from './kit.ts';

function indexOfBytes(hay: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** Whether a request body carries `key`: in any string value, as base64 bytes or as hex. */
function carries(body: string, key: Uint8Array): boolean {
  const hex = bytesToHex(key);
  const strings: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(JSON.parse(body));
  return strings.some((s) => {
    if (s.toLowerCase().includes(hex)) return true;
    try {
      return indexOfBytes(base64Decode(s), key) >= 0;
    } catch {
      return false;
    }
  });
}

const sent = (key: Uint8Array) => requestLog.filter((b) => carries(b, key)).length;

describe("the recovery code's public key stays here", () => {
  it('through creation, lookup and replacement; only a real signature sends it', async () => {
    requestLog.length = 0;
    // Creation.
    const w = await planTestWallet();
    expect(selfCheckRecoveryCode(w.recovery.words)).toBe(true);
    await sendFromExchange(w.plan.feeAccount, 5n * XLM);
    await confirm((await prepareDeployment(cfg, w.plan, w.feePayer)).record, w.feePayer);
    expect((await verifyCreation(cfg, w.plan)).state).toBe('created');
    expect((await runPresignedChecks(cfg, w.plan)).passkey.ok).toBe(true);
    const recovery = { publicKey: w.recovery.signing.publicKey, backupFeeSignerPublicKey: w.recovery.backup.publicKey, feeAccountPublicKey: w.passkey.fee.publicKey };
    expect((await checkRecoveryRule(cfg, { account: w.account, recovery })).state).toBe('ok');
    const backup = await prepareAddBackupSigner(cfg, w.plan, w.feePayer);
    if (backup) await confirm(backup, w.feePayer);
    const move = await prepareMoveExcess(cfg, { feePayer: w.feePayer, wallet: w.account });
    if (move) await confirm(move.record, w.feePayer);

    // Looking the wallet up from the words, as the recovery tool does.
    const found = await findWalletByRecoveryCode(cfg, w.recovery.words);
    expect(found.state).toBe('found');
    if (found.state !== 'found') return;
    await readWalletAccount(cfg, w.account);
    await recoveryFeeSources(cfg, found);
    expect(sent(w.recovery.signing.publicKey)).toBe(0);

    // Replacement, signed by the passkey; the new code is checked locally and on the account.
    await fundWallet(w.account, 3n * XLM);
    const r2 = newRecoveryCode();
    expect(selfCheckRecoveryCode(r2.words)).toBe(true);
    const fee = w.passkey.fee.publicKey;
    const rep = await prepareReplaceRecovery(cfg, {
      feePayer: w.feePayer,
      authorization: passkeyAuthorization(w).authorization,
      oldRuleId: 1,
      recovery: { publicKey: r2.signing.publicKey, backupFeeSignerPublicKey: r2.backup.publicKey, feeAccountPublicKey: fee },
      lookupSecretKey: r2.lookup.secretKey,
    });
    await confirm(rep.record, w.feePayer);
    const newKeys = { publicKey: r2.signing.publicKey, backupFeeSignerPublicKey: r2.backup.publicKey, feeAccountPublicKey: fee };
    expect(await checkRecoveryRule(cfg, { account: w.account, recovery: newKeys })).toEqual({ state: 'ok', ruleId: 2 });
    const wallet = await readWalletAccount(cfg, w.account);
    if (wallet.state === 'missing') throw new Error('no wallet');
    for (let i = 0; i < 3; i++) {
      const account = await readClassicAccount(cfg, w.plan.feeAccount);
      if (account.state !== 'live') break;
      const change = feeSignerHousekeeping(wallet.value.view, account.value);
      if (change === null) break;
      const record = await prepareFeeSignerChange(cfg, { feePayer: w.feePayer, change });
      if (record) await confirm(record, w.feePayer);
    }
    expect(sent(w.recovery.signing.publicKey)).toBe(0);
    expect(sent(r2.signing.publicKey)).toBe(0);

    // The search works: a real transaction the new code signs does carry its key.
    const next = await findWalletByRecoveryCode(cfg, r2.words);
    if (next.state !== 'found') throw new Error('the new code is not on the wallet');
    const to = (await theExchange()).keypair.publicKey();
    const transfer = await prepareRecoveryTransfer(cfg, { found: next, feePayer: w.feePayer, to, amount: XLM });
    await confirm(transfer.record, w.feePayer);
    expect(sent(r2.signing.publicKey)).toBeGreaterThan(0);
  });
});
