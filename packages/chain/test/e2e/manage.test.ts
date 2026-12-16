import { describe, expect, it } from 'vitest';
import {
  type Signer,
  deriveHardeningKeyPair,
  decodeContractAddress,
  hardeningSigner as hardeningSignerOf,
  mlDsaPublicKeyHash,
  recoverySigner as recoverySignerOf,
} from '@manatee/core';
import {
  type AccountAuthorization,
  ContractCallError,
  feeSignerHousekeeping,
  lookupRecoveryIndex,
  passkeyAccountSigner,
  prepareAddPasskey,
  prepareFeeSignerChange,
  prepareProtectionOff,
  prepareProtectionOffFinish,
  prepareProtectionOn,
  prepareProtectionOnFinish,
  prepareRemoveRule,
  prepareRename,
  prepareReplaceRecovery,
  prepareSend,
  prepareUndoProtectionStep,
  readClassicAccount,
  readWalletAccount,
  recoveryCodeAccountSigner,
  signInData,
  softwareFeePayer,
  submitRecord,
  walletContracts,
} from '../../src/index.ts';
import { cfg } from './env.ts';
import { fees } from './fees.ts';
import { XLM, confirm, fundWallet, newPasskey, newRecoveryCode, settledTestWallet, theExchange } from './kit.ts';

async function view(account: string) {
  const a = await readWalletAccount(cfg, account);
  if (a.state !== 'live') throw new Error('account not live');
  return a.value.view;
}

async function feeAccount(address: string) {
  const a = await readClassicAccount(cfg, address);
  if (a.state !== 'live') throw new Error('fee account not live');
  return a.value;
}

const auth = (account: string, ruleId: number, sign: AccountAuthorization['sign']): AccountAuthorization => ({ account, ruleId, sign });

describe('account changes', () => {
  it('adds a second passkey and uses it, removes the first, renames', async () => {
    const w = await settledTestWallet();
    await fundWallet(w.account, 5n * XLM);
    const p2 = newPasskey(w.account);
    // Step 1: its fee key becomes a signer of the fee account. Step 2: the rule.
    const s1 = await prepareFeeSignerChange(cfg, { feePayer: w.feePayer, change: { add: [p2.fee.publicKey] } });
    fees.record('fee account: add a signer', (await confirm(s1!, w.feePayer)).feeCharged);
    const add = await prepareAddPasskey(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 0, w.passkey.accountSigner), name: 'manatee#02', passkey: p2.keys });
    fees.record('add a passkey', (await confirm(add.record, w.feePayer)).feeCharged, add);
    let v = await view(w.account);
    expect(v.passkeys.map((p) => [p.rule.id, p.rule.name])).toEqual([[0, 'manatee#01'], [2, 'manatee#02']]);

    // A fresh device signs in with the second passkey.
    const signIn = await signInData(cfg, { contractId: decodeContractAddress(w.account), credentialId: p2.keys.credentialId, feePublicKey: p2.fee.publicKey });
    if (signIn.state !== 'ready') throw new Error(signIn.state);
    expect(signIn.knownCode).toBe(true);
    expect(signIn.rules.map((r) => r.rule.id)).toEqual([2]);
    expect(signIn.feeAccount.address).toBe(w.plan.feeAccount);
    expect(signIn.feeAccount.feeKeyIsSigner).toBe(true);
    expect(signIn.pendingSignerChange).toBeNull();
    expect(signIn.excessToMove).toBe(false);

    // It pays and signs.
    const payer2 = softwareFeePayer(w.plan.feeAccount, p2.fee.secretKey);
    const send = await prepareSend(cfg, { feePayer: payer2, authorization: auth(w.account, 2, p2.accountSigner), to: (await theExchange()).keypair.publicKey(), amount: XLM });
    if (!send.ok) throw new Error('refused');
    await confirm(send.prepared.record, payer2);

    // Remove the first passkey: the rule (signed by the second), then its fee signer (the master key).
    const rm = await prepareRemoveRule(cfg, { feePayer: payer2, authorization: auth(w.account, 2, p2.accountSigner), ruleId: 0 });
    fees.record('remove a passkey', (await confirm(rm.record, payer2)).feeCharged, rm);
    v = await view(w.account);
    const change = feeSignerHousekeeping(v, await feeAccount(w.plan.feeAccount));
    expect(change).toEqual({ remove: [], add: [], masterWeight: 0 });
    await confirm((await prepareFeeSignerChange(cfg, { feePayer: payer2, change: change! }))!, payer2);
    const fee = await feeAccount(w.plan.feeAccount);
    expect(fee.masterWeight).toBe(0);
    expect(feeSignerHousekeeping(v, fee)).toBeNull();
    // The first passkey's fee key no longer pays.
    const old = await prepareFeeSignerChange(cfg, { feePayer: w.feePayer, change: { add: [new Uint8Array(32).fill(1)] } });
    expect((await submitRecord(cfg, old!)).outcome.status).toBe('failed');

    const ren = await prepareRename(cfg, { feePayer: payer2, authorization: auth(w.account, 2, p2.accountSigner), ruleId: 2, name: 'phone' });
    fees.record('rename', (await confirm(ren.record, payer2)).feeCharged, ren);
    expect((await view(w.account)).passkeys.map((p) => p.rule.name)).toEqual(['phone']);
  });

  it('replaces the recovery code: the old one is dead on the account and the fee account', async () => {
    const w = await settledTestWallet();
    await fundWallet(w.account, 5n * XLM);
    const r2 = newRecoveryCode();
    const fee = w.passkey.fee.publicKey;
    const rep = await prepareReplaceRecovery(cfg, {
      feePayer: w.feePayer,
      authorization: auth(w.account, 0, w.passkey.accountSigner),
      oldRuleId: 1,
      recovery: { publicKey: r2.signing.publicKey, backupFeeSignerPublicKey: r2.backup.publicKey, feeAccountPublicKey: fee },
      lookupSecretKey: r2.lookup.secretKey,
    });
    fees.record('replace the recovery code', (await confirm(rep.record, w.feePayer)).feeCharged, rep);
    const v = await view(w.account);
    expect(v.recoveryRules.map((r) => r.rule.id)).toEqual([2]);
    // One transaction each: the old backup signer off first, then the new one on.
    const off = feeSignerHousekeeping(v, await feeAccount(w.plan.feeAccount));
    expect(off).toEqual({ remove: [w.recovery.backup.publicKey], add: [] });
    fees.record('fee account: old backup signer off', (await confirm((await prepareFeeSignerChange(cfg, { feePayer: w.feePayer, change: off! }))!, w.feePayer)).feeCharged);
    const on = feeSignerHousekeeping(v, await feeAccount(w.plan.feeAccount));
    expect(on).toEqual({ remove: [], add: [r2.backup.publicKey] });
    fees.record('fee account: new backup signer on', (await confirm((await prepareFeeSignerChange(cfg, { feePayer: w.feePayer, change: on! }))!, w.feePayer)).feeCharged);
    expect(feeSignerHousekeeping(v, await feeAccount(w.plan.feeAccount))).toBeNull();

    // Both lookup keys stay in the index.
    expect(await lookupRecoveryIndex(cfg, w.recovery.lookup.publicKey)).toBe(w.account);
    expect(await lookupRecoveryIndex(cfg, r2.lookup.publicKey)).toBe(w.account);

    const to = (await theExchange()).keypair.publicKey();
    // The old code cannot sign for the account…
    const oldPayer = softwareFeePayer(w.plan.feeAccount, w.recovery.backup.secretKey);
    const dead = await prepareSend(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 1, w.recoveryAccountSigner), to, amount: XLM }).catch((e: unknown) => e);
    expect(dead).toBeInstanceOf(ContractCallError);
    // …nor pay from the fee account.
    const deadFee = await prepareFeeSignerChange(cfg, { feePayer: oldPayer, change: { add: [new Uint8Array(32).fill(2)] } });
    const out = await submitRecord(cfg, deadFee!);
    expect(out.outcome.status === 'failed' && out.outcome.codes[0]).toBe('txBadAuth');

    // The new code does both.
    const newSigner: Signer = recoverySignerOf(walletContracts(cfg), { publicKey: r2.signing.publicKey, backupFeeSignerPublicKey: r2.backup.publicKey, feeAccountPublicKey: fee });
    const newPayer = softwareFeePayer(w.plan.feeAccount, r2.backup.secretKey);
    const alive = await prepareSend(cfg, { feePayer: newPayer, authorization: auth(w.account, 2, recoveryCodeAccountSigner(newSigner, r2.signing)), to, amount: XLM });
    if (!alive.ok) throw new Error('refused');
    fees.record('send XLM, recovery code (ML-DSA-87)', (await confirm(alive.prepared.record, newPayer)).feeCharged, alive.prepared);
  });

  it('switches protection on, uses it, switches it off, and undoes a first step', async () => {
    const w = await settledTestWallet();
    await fundWallet(w.account, 5n * XLM);
    const to = (await theExchange()).keypair.publicKey();
    const contractId = decodeContractAddress(w.account);
    const hardening = deriveHardeningKeyPair(w.passkey.prf, contractId);
    const hardened = passkeyAccountSigner({
      signer: w.passkey.signer,
      assert: async (c) => w.passkey.authenticator.assert(c),
      hardening: { signer: hardeningSignerOf(walletContracts(cfg), mlDsaPublicKeyHash(hardening.publicKey)), contractId, prf: () => w.passkey.prf },
    });
    const plain = w.passkey.accountSigner;

    const on1 = await prepareProtectionOn(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 0, plain), name: 'manatee#01', passkey: w.passkey.keys, hardeningKeyHash: mlDsaPublicKeyHash(hardening.publicKey) });
    fees.record('protection on, step 1', (await confirm(on1.record, w.feePayer)).feeCharged, on1);
    let v = await view(w.account);
    expect(v.passkeys.map((p) => [p.rule.id, p.kind])).toEqual([[0, 'p256'], [2, 'p256-hardened']]);
    const mid = await signInData(cfg, { contractId, credentialId: w.passkey.keys.credentialId });
    expect(mid.state === 'ready' && mid.rules.length).toBe(2);

    const on2 = await prepareProtectionOnFinish(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 2, hardened), plainRuleId: 0 });
    fees.record('protection on, step 2', (await confirm(on2.record, w.feePayer)).feeCharged, on2);
    v = await view(w.account);
    expect(v.protection).toBe('post-quantum');

    const pay = await prepareSend(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 2, hardened), to, amount: XLM });
    if (!pay.ok) throw new Error('refused');
    fees.record('send XLM, passkey with ML-DSA-87', (await confirm(pay.prepared.record, w.feePayer)).feeCharged, pay.prepared);
    // The passkey alone cannot sign the two-signer rule.
    await expect(prepareSend(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 2, plain), to, amount: XLM })).rejects.toBeInstanceOf(ContractCallError);

    const off1 = await prepareProtectionOff(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 2, hardened), name: 'manatee#01', passkey: w.passkey.keys });
    await confirm(off1.record, w.feePayer);
    expect((await view(w.account)).protection).toBe('classical');
    const off2 = await prepareProtectionOffFinish(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 3, plain), hardenedRuleId: 2 });
    await confirm(off2.record, w.feePayer);
    expect((await view(w.account)).passkeys.map((p) => [p.rule.id, p.kind])).toEqual([[3, 'p256']]);

    // Step 1 again, then undone with the plain rule.
    const again = await prepareProtectionOn(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 3, plain), name: 'manatee#01', passkey: w.passkey.keys, hardeningKeyHash: mlDsaPublicKeyHash(hardening.publicKey) });
    await confirm(again.record, w.feePayer);
    const undo = await prepareUndoProtectionStep(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 3, plain), addedRuleId: 4 });
    await confirm(undo.record, w.feePayer);
    expect((await view(w.account)).passkeys.map((p) => [p.rule.id, p.kind])).toEqual([[3, 'p256']]);
  });
});
