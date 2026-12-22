import { describe, expect, it } from 'vitest';
import {
  feeAccountStatus,
  lookupRecoveryIndex,
  prepareAddBackupSigner,
  prepareDeployment,
  prepareMoveExcess,
  readClassicAccount,
  readTokenBalance,
  readWalletAccount,
  checkRecoveryRule,
  runPresignedChecks,
  submitRecord,
  verifyCreation,
  creationFunding,
  ContractCallError,
  PRESIGNED_CHECK_LEDGERS,
  creationAddress,
  planWalletCreation,
  presignCheck,
  softwareFeePayer,
} from '../../src/index.ts';
import { ed25519KeyPairFromSeed, secureRandomBytes } from '@manatee/core';
import { cfg, network } from './env.ts';
import { XLM, confirm, newPasskey, newRecoveryCode, planTestWallet, sendFromExchange, theExchange } from './kit.ts';
import { fees } from './fees.ts';

describe('creating a wallet', () => {
  it('goes from exactly 5 XLM to 3.5 XLM in the fee account and the rest in the wallet', async () => {
    const w = await planTestWallet();
    expect((await verifyCreation(cfg, w.plan)).state).toBe('missing');
    expect((await creationFunding(cfg, w.plan)).state).toBe('missing');
    await sendFromExchange(w.plan.feeAccount, 5n * XLM);
    expect(await creationFunding(cfg, w.plan)).toEqual({ state: 'funded', balance: 5n * XLM });

    const deploy = await prepareDeployment(cfg, w.plan, w.feePayer);
    const created = await confirm(deploy.record, w.feePayer);
    fees.record('create wallet', created.feeCharged, deploy);
    const state = await verifyCreation(cfg, w.plan);
    expect(state.state).toBe('created');

    const account = await readWalletAccount(cfg, w.account);
    if (account.state !== 'live') throw new Error('not live');
    expect(account.value.knownCode).toBe(true);
    expect(account.value.view.passkeys.map((p) => p.kind)).toEqual(['p256']);
    expect(account.value.view.recoveryRules).toHaveLength(1);
    expect(account.value.view.feeAccount?.address).toBe(w.plan.feeAccount);
    expect(await lookupRecoveryIndex(cfg, w.recovery.lookup.publicKey)).toBe(w.account);

    expect(await runPresignedChecks(cfg, w.plan)).toEqual({ passkey: { ok: true }, recovery: { ok: true, notSimulated: true } });

    const backup = await prepareAddBackupSigner(cfg, w.plan, w.feePayer);
    if (backup === null) throw new Error('backup signer already there');
    fees.record('fee account: add a signer', (await confirm(backup, w.feePayer)).feeCharged);
    expect(await prepareAddBackupSigner(cfg, w.plan, w.feePayer)).toBeNull();

    const move = await prepareMoveExcess(cfg, { feePayer: w.feePayer, wallet: w.account });
    if (move === null) throw new Error('nothing to move');
    fees.record('move excess into the wallet', (await confirm(move.record, w.feePayer)).feeCharged, move);

    const fee = await readClassicAccount(cfg, w.plan.feeAccount);
    if (fee.state !== 'live') throw new Error('no fee account');
    expect(fee.value.signers.map((s) => s.publicKey)).toEqual([w.recovery.backup.publicKey]);
    expect(fee.value.locked).toBe(15n * XLM / 10n);
    const status = feeAccountStatus(cfg, fee.value);
    expect(status.balance).toBeGreaterThanOrEqual(35n * XLM / 10n);
    expect(status.balance).toBeLessThan(35n * XLM / 10n + XLM / 100n);
    expect(status.shouldMoveExcess).toBe(false);
    const wallet = await readTokenBalance(cfg, network.nativeToken, w.account);
    expect(wallet + fee.value.balance).toBeLessThan(5n * XLM);
    expect(wallet).toBeGreaterThan(XLM);
    expect(await prepareMoveExcess(cfg, { feePayer: w.feePayer, wallet: w.account })).toBeNull();
  });

  it('takes a passkey check signed before the recovery code exists', async () => {
    const ephemeral = ed25519KeyPairFromSeed(secureRandomBytes(32));
    const account = creationAddress(cfg, ephemeral.secretKey);
    const passkey = newPasskey(account);
    const expiresAt = (await cfg.rpc.getLatestLedger()).sequence + PRESIGNED_CHECK_LEDGERS;
    const check = await presignCheck(cfg, { account, ruleId: 0, expiresAt, sign: passkey.accountSigner });
    const recovery = newRecoveryCode();
    const keys = {
      ephemeralSecretKey: ephemeral.secretKey,
      passkey: passkey.keys,
      recovery: {
        publicKey: recovery.signing.publicKey,
        backupFeeSignerPublicKey: recovery.backup.publicKey,
        lookupSecretKey: recovery.lookup.secretKey,
        lookupPublicKey: recovery.lookup.publicKey,
      },
    };
    await expect(planWalletCreation(cfg, { ...keys, signPasskeyCheck: { ...check, ruleId: 1 } })).rejects.toThrow(/rule 0/);
    const plan = await planWalletCreation(cfg, { ...keys, signPasskeyCheck: check });
    expect(plan.checks.passkey).toEqual(check);
    expect(plan.checks.recovery).toBeUndefined();
    expect(plan.checksExpireAt).toBe(expiresAt);

    await sendFromExchange(plan.feeAccount, 5n * XLM);
    const payer = softwareFeePayer(plan.feeAccount, passkey.fee.secretKey);
    await confirm((await prepareDeployment(cfg, plan, payer)).record, payer);
    expect((await verifyCreation(cfg, plan)).state).toBe('created');
    expect(await runPresignedChecks(cfg, plan)).toEqual({ passkey: { ok: true }, recovery: { ok: true, notSimulated: true } });
    // The recovery code signed nothing: its rule is compared with what was computed.
    const ownKeys = { publicKey: recovery.signing.publicKey, backupFeeSignerPublicKey: recovery.backup.publicKey, feeAccountPublicKey: passkey.fee.publicKey };
    expect(await checkRecoveryRule(cfg, { account: plan.account, recovery: ownKeys })).toEqual({ state: 'ok', ruleId: 1 });
    const otherFee = { ...ownKeys, feeAccountPublicKey: new Uint8Array(32).fill(9) };
    expect(await checkRecoveryRule(cfg, { account: plan.account, recovery: otherFee })).toEqual({ state: 'different', ruleId: 1, reason: 'key-data' });
  });

  it('treats a deployment someone else submitted first as success', async () => {
    const w = await planTestWallet();
    await sendFromExchange(w.plan.feeAccount, 5n * XLM);
    const mine = await prepareDeployment(cfg, w.plan, w.feePayer);
    // Someone else submits the same creation request first, paying from their own account.
    const ex = await theExchange();
    await confirm((await prepareDeployment(cfg, w.plan, ex.payer)).record, ex.payer);
    const { outcome } = await submitRecord(cfg, mine.record, { feePayer: w.feePayer });
    expect(outcome.status).toBe('failed');
    expect((await verifyCreation(cfg, w.plan)).state).toBe('created');
    // Preparing it again now fails in simulation, and the chain still says created.
    await expect(prepareDeployment(cfg, w.plan, w.feePayer)).rejects.toBeInstanceOf(ContractCallError);
  });

  it('refuses a creation whose recovery lookup key is already taken', async () => {
    const first = await planTestWallet();
    await sendFromExchange(first.plan.feeAccount, 5n * XLM);
    await confirm((await prepareDeployment(cfg, first.plan, first.feePayer)).record, first.feePayer);
    expect(await lookupRecoveryIndex(cfg, first.recovery.lookup.publicKey)).toBe(first.account);

    const second = await planTestWallet({ recovery: first.recovery });
    expect(await lookupRecoveryIndex(cfg, second.recovery.lookup.publicKey)).toBe(first.account); // a wallet checks a new code is not registered yet
    await sendFromExchange(second.plan.feeAccount, 5n * XLM);
    const refused = await prepareDeployment(cfg, second.plan, second.feePayer).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ContractCallError);
    expect((refused as ContractCallError).contractErrorCode).toBe(4300);
    expect((await verifyCreation(cfg, second.plan)).state).toBe('missing');
  });
});
