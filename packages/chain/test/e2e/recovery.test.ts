import { describe, expect, it } from 'vitest';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk/base';
import {
  type Op,
  type Signer,
  addPasskeyRuleOp,
  ed25519KeyPairFromSeed,
  encodeAccountAddress,
  recoverySigner as recoverySignerOf,
  scvStruct,
  scvU32,
  secureRandomBytes,
  walletDeployment,
} from '@manatee/core';
import {
  combinedAccountSigner,
  creationAddress,
  exportRecoveryCall,
  findWalletByRecoveryCode,
  prepareContractCall,
  prepareRecoveryTransfer,
  prepareSend,
  prepareSweepFeeAccount,
  readClassicAccount,
  readTokenBalance,
  readWalletAccount,
  recoveryCodeAccountSigner,
  recoveryFeeSources,
  softwareFeePayer,
  submitRecord,
  transferCall,
  walletContracts,
  withSignedEnvelope,
} from '../../src/index.ts';
import { cfg, network } from './env.ts';
import { fees } from './fees.ts';
import { XLM, confirm, fundWallet, newPasskey, newRecoveryCode, sendFromExchange, settledTestWallet, theExchange } from './kit.ts';

const balance = (a: string) => readTokenBalance(cfg, cfg.nativeToken, a);

describe('recovery from 24 words', () => {
  it('finds the wallet and pays in each of the three ways', async () => {
    const w = await settledTestWallet();
    await fundWallet(w.account, 10n * XLM);
    const found = await findWalletByRecoveryCode(cfg, w.recovery.words);
    if (found.state !== 'found') throw new Error(found.state);
    expect(found.account).toBe(w.account);
    expect(found.feeAccount).toBe(w.plan.feeAccount);
    expect(found.rule.rule.id).toBe(1);
    const to = Keypair.random().publicKey();

    // 1. The wallet's own fee account, through the backup signer.
    const sources = await recoveryFeeSources(cfg, found);
    expect(sources.walletFeeAccount.usable).toBe(true);
    expect(sources.ownAccount.usable).toBe(false);
    const t1 = await prepareRecoveryTransfer(cfg, { found, feePayer: sources.walletFeeAccount.payer, to, amount: 2n * XLM });
    fees.record('send XLM, recovery code (ML-DSA-87)', (await confirm(t1.record, sources.walletFeeAccount.payer)).feeCharged, t1);
    expect(await balance(to)).toBe(2n * XLM);

    // 2. A fresh fee account at the backup signer's own address.
    const own = encodeAccountAddress(found.keys.backup.publicKey);
    await sendFromExchange(own, 3n * XLM);
    const sources2 = await recoveryFeeSources(cfg, found);
    expect(sources2.ownAccount.usable).toBe(true);
    const t2 = await prepareRecoveryTransfer(cfg, { found, feePayer: sources2.ownAccount.payer, to, amount: XLM });
    await confirm(t2.record, sources2.ownAccount.payer);
    expect(await balance(to)).toBe(3n * XLM);

    // 3. Exported: authorisation signed here, envelope signed and submitted elsewhere.
    const ex = await theExchange();
    const exported = await exportRecoveryCall(cfg, {
      found,
      source: ex.keypair.publicKey(),
      call: transferCall(cfg.nativeToken, found.account, to, XLM),
    });
    expect(exported.record.authExpirationLedger! - (await cfg.rpc.getLatestLedger()).sequence).toBeGreaterThan(600);
    const tx = TransactionBuilder.fromXDR(exported.record.envelope, cfg.networkPassphrase);
    expect(tx.signatures).toHaveLength(0);
    tx.sign(ex.keypair);
    const signed = withSignedEnvelope(exported.record, tx.toEnvelope().toXDR('base64'));
    expect((await submitRecord(cfg, signed)).outcome.status).toBe('confirmed');
    expect(await balance(to)).toBe(4n * XLM);

    // Empty the wallet's fee account too (the backup signer signs).
    const back = Keypair.random().publicKey();
    await sendFromExchange(back, 2n * XLM);
    const sweep = await prepareSweepFeeAccount(cfg, { feePayer: sources.walletFeeAccount.payer, destination: back });
    await confirm(sweep, sources.walletFeeAccount.payer);
    expect((await readClassicAccount(cfg, w.plan.feeAccount)).state).toBe('missing');
  });

  it('says when a code is not registered or was replaced', async () => {
    const r = newRecoveryCode();
    expect((await findWalletByRecoveryCode(cfg, r.words)).state).toBe('not-registered');
    const w = await settledTestWallet();
    // Wallet found by address, but this code is not in it.
    expect((await findWalletByRecoveryCode(cfg, r.words, w.account)).state).toBe('revoked');
  });
});

describe('a two-of-three recovery rule behind the threshold policy', () => {
  it('is created by the constructor and pays with two of the three codes', async () => {
    const ephemeral = ed25519KeyPairFromSeed(secureRandomBytes(32));
    const account = creationAddress(cfg, ephemeral.secretKey);
    const passkey = newPasskey(account);
    const codes = [newRecoveryCode(), newRecoveryCode(), newRecoveryCode()];
    const contracts = walletContracts(cfg);
    const signers: Signer[] = codes.map((c) =>
      recoverySignerOf(contracts, { publicKey: c.signing.publicKey, backupFeeSignerPublicKey: c.backup.publicKey, feeAccountPublicKey: passkey.fee.publicKey }),
    );
    const ops: Op[] = [
      addPasskeyRuleOp({ contracts, name: 'manatee#01', passkey: passkey.keys }),
      {
        op: 'AddRule',
        contextType: { type: 'Default' },
        name: 'recovery 2 of 3',
        validUntil: null,
        signers,
        policies: [{ policy: network.fixtures.thresholdPolicy, param: scvStruct({ threshold: scvU32(2) }) }],
      },
    ];
    const d = walletDeployment({ networkPassphrase: cfg.networkPassphrase, deployer: cfg.contracts.deployer, wasmHash: cfg.accountWasmHash, ephemeralSecretKey: ephemeral.secretKey, ops });
    expect(d.address).toBe(account);
    const feeAccount = encodeAccountAddress(passkey.fee.publicKey);
    const payer = softwareFeePayer(feeAccount, passkey.fee.secretKey);
    await sendFromExchange(feeAccount, 10n * XLM);
    const deploy = await prepareContractCall(cfg, { feePayer: payer, call: { contract: cfg.contracts.deployer, fn: 'deploy', args: d.deployArgs }, label: 'create 2 of 3' });
    fees.record('create a wallet with a 2-of-3 recovery rule', (await confirm(deploy.record, payer)).feeCharged, deploy);
    const live = await readWalletAccount(cfg, account);
    if (live.state !== 'live') throw new Error('not created');
    expect(live.value.rules[1]?.policies).toEqual([network.fixtures.thresholdPolicy]);
    expect(live.value.view.customRules.map((r) => r.reason)).toEqual(['policies']);

    await fundWallet(account, 5n * XLM);
    const to = Keypair.random().publicKey();
    const two = combinedAccountSigner(recoveryCodeAccountSigner(signers[0]!, codes[0]!.signing), recoveryCodeAccountSigner(signers[2]!, codes[2]!.signing));
    const pay = await prepareSend(cfg, { feePayer: payer, authorization: { account, ruleId: 1, sign: two }, to, amount: 2n * XLM });
    if (!pay.ok) throw new Error('refused');
    fees.record('send XLM, 2 of 3 recovery codes', (await confirm(pay.prepared.record, payer)).feeCharged, pay.prepared);
    expect(await balance(to)).toBe(2n * XLM);

    // One of three is not enough.
    const one = recoveryCodeAccountSigner(signers[1]!, codes[1]!.signing);
    await expect(prepareSend(cfg, { feePayer: payer, authorization: { account, ruleId: 1, sign: one }, to, amount: XLM })).rejects.toThrow();
    // The first tool does not handle such a rule.
    expect((await findWalletByRecoveryCode(cfg, codes[0]!.words, account)).state).toBe('unsupported');
  });
});
