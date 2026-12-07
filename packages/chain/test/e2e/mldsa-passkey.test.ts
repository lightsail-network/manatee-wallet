/**
 * A wallet whose passkeys are ML-DSA (RFC 9964), on the local network:
 * created with an ML-DSA-87 passkey (its key registered by the constructor
 * and read back), its pre-signed check, a payment, a sign-in from a fresh
 * store (the key read from the registry), a second ML-DSA passkey added by
 * pairing (version 2 add request), used, removed, and the recovery code
 * moving money out.
 */
import { describe, expect, it } from 'vitest';
import {
  type PasskeyPublicKeys,
  PRF_INPUT,
  addRequestChallenge,
  buildAddRequest,
  decodeContractAddress,
  deriveFeeKeyPair,
  makePairingCode,
  mlDsaPublicKeyHash,
  passkeySigner,
  verifyAddRequest,
} from '@manatee/core';
import { SOFT_ORIGIN, SOFT_RP_ID, SoftMlDsaAuthenticator } from '@manatee/core/testing';
import {
  type AccountAuthorization,
  checkPasskeyRule,
  feeSignerHousekeeping,
  findWalletByRecoveryCode,
  offeredPasskeyAlgorithms,
  passkeyAccountSigner,
  prepareAddPasskey,
  prepareFeeSignerChange,
  prepareProtectionOn,
  prepareRecoveryTransfer,
  prepareRemoveRule,
  prepareSend,
  readClassicAccount,
  readRegisteredKey,
  readWalletAccount,
  recoveryAuthorization,
  runPresignedChecks,
  signInData,
  softwareFeePayer,
  walletContracts,
} from '../../src/index.ts';
import { cfg } from './env.ts';
import { fees } from './fees.ts';
import { XLM, confirm, fundWallet, settledTestWallet, theExchange } from './kit.ts';

const auth = (account: string, ruleId: number, sign: AccountAuthorization['sign']): AccountAuthorization => ({ account, ruleId, sign });

describe('ML-DSA passkeys', () => {
  it('the local network offers them', () => {
    expect(offeredPasskeyAlgorithms(cfg)).toEqual([-50, -49, -48, -7]);
  });

  it('create, pay, sign in afresh, add by pairing, remove, recover', async () => {
    const w = await settledTestWallet(5n * XLM, { mlDsa: 'ML-DSA-87' });
    const first = w.passkey.keys.publicKey;
    expect(first.algorithm).toBe('ML-DSA-87');
    // The key is in the registry, under the hash in key_data.
    const reg = await readRegisteredKey(cfg, mlDsaPublicKeyHash(first.bytes));
    expect(reg.state === 'live' && reg.value).toEqual(first.bytes);
    // The pre-signed check (signed before the account existed) runs.
    expect((await runPresignedChecks(cfg, w.plan)).passkey).toEqual({ ok: true });
    let view = (await readWalletAccount(cfg, w.account));
    if (view.state === 'missing') throw new Error('no wallet');
    expect(view.value.view.passkeys.map((p) => p.kind)).toEqual(['ml-dsa-passkey']);
    expect(view.value.view.protection).toBe('post-quantum');

    // Hardening is refused before anything is signed.
    expect(() =>
      prepareProtectionOn(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 0, w.passkey.accountSigner), name: 'manatee#01', passkey: w.passkey.keys, hardeningPublicKey: new Uint8Array(2592) }),
    ).toThrow(/hardening/);

    // It pays.
    await fundWallet(w.account, 5n * XLM);
    const to = (await theExchange()).keypair.publicKey();
    const send = await prepareSend(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 0, w.passkey.accountSigner), to, amount: XLM });
    if (!send.ok) throw new Error('refused');
    fees.record('send, ML-DSA-87 passkey', (await confirm(send.prepared.record, w.feePayer)).feeCharged, send.prepared);

    // A fresh store signs in: the key comes from the registry, and it signs with that.
    const a1 = w.passkey.authenticator;
    const fee1 = deriveFeeKeyPair(a1.prf(PRF_INPUT), decodeContractAddress(w.account));
    const signIn = await signInData(cfg, { contractId: decodeContractAddress(w.account), credentialId: a1.credentialId, feePublicKey: fee1.publicKey });
    if (signIn.state !== 'ready') throw new Error(signIn.state);
    expect(signIn.publicKey).toEqual(first);
    expect(signIn.rules.map((r) => r.rule.id)).toEqual([0]);
    expect(signIn.feeAccount.feeKeyIsSigner).toBe(true);
    const fresh = passkeyAccountSigner({ signer: signIn.rules[0]!.rule.signers[0]!, publicKey: signIn.publicKey!, assert: async (c) => a1.assert(c) });

    // A second device: an ML-DSA-65 passkey, added by pairing (a version 2 request).
    const pairing = makePairingCode({ networkPassphrase: cfg.networkPassphrase, contractId: decodeContractAddress(w.account) });
    const a2 = new SoftMlDsaAuthenticator({ seed: new Uint8Array(32).map((_, i) => i + 7), credentialId: new Uint8Array(24).fill(0x5a), param: 'ML-DSA-65' });
    const fee2 = deriveFeeKeyPair(a2.prf(PRF_INPUT), decodeContractAddress(w.account));
    const p2: PasskeyPublicKeys = { publicKey: a2.key, feePublicKey: fee2.publicKey, credentialId: a2.credentialId };
    const request = buildAddRequest(p2, a2.assert(addRequestChallenge(pairing, p2)));
    expect(request.startsWith('MANATEE-ADD-2.')).toBe(true);
    const checked = verifyAddRequest({ request, pairing, origin: SOFT_ORIGIN, rpId: SOFT_RP_ID });
    if (!checked.ok) throw new Error(checked.problems.join());
    const s1 = await prepareFeeSignerChange(cfg, { feePayer: w.feePayer, change: { add: [checked.passkey.feePublicKey] } });
    await confirm(s1!, w.feePayer);
    const add = await prepareAddPasskey(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 0, fresh), name: 'manatee#02', passkey: checked.passkey });
    fees.record('add an ML-DSA-65 passkey (register + rule)', (await confirm(add.record, w.feePayer)).feeCharged, add);
    const check = await checkPasskeyRule(cfg, { account: w.account, passkey: checked.passkey });
    expect(check).toEqual({ state: 'ok', ruleId: 2 });

    // The second passkey signs in and pays.
    const signIn2 = await signInData(cfg, { contractId: decodeContractAddress(w.account), credentialId: a2.credentialId, feePublicKey: fee2.publicKey });
    if (signIn2.state !== 'ready') throw new Error(signIn2.state);
    expect(signIn2.publicKey).toEqual(a2.key);
    const payer2 = softwareFeePayer(w.plan.feeAccount, fee2.secretKey);
    const sign2 = passkeyAccountSigner({ signer: passkeySigner(walletContracts(cfg), p2), publicKey: signIn2.publicKey!, assert: async (c) => a2.assert(c) });
    const send2 = await prepareSend(cfg, { feePayer: payer2, authorization: auth(w.account, 2, sign2), to, amount: XLM });
    if (!send2.ok) throw new Error('refused');
    await confirm(send2.prepared.record, payer2);

    // The first removes the second; its fee signer goes after.
    const rm = await prepareRemoveRule(cfg, { feePayer: w.feePayer, authorization: auth(w.account, 0, fresh), ruleId: 2 });
    await confirm(rm.record, w.feePayer);
    view = await readWalletAccount(cfg, w.account);
    if (view.state === 'missing') throw new Error('no wallet');
    expect(view.value.view.passkeys.map((p) => p.rule.id)).toEqual([0]);
    const feeAccount = await readClassicAccount(cfg, w.plan.feeAccount);
    if (feeAccount.state !== 'live') throw new Error('no fee account');
    const change = feeSignerHousekeeping(view.value.view, feeAccount.value);
    expect(change?.remove?.map((k) => Buffer.from(k).toString('hex'))).toEqual([Buffer.from(fee2.publicKey).toString('hex')]);
    await confirm((await prepareFeeSignerChange(cfg, { feePayer: w.feePayer, change: change! }))!, w.feePayer);
    // The removed passkey signs in to no rule: removed, with its key in the registry all the same.
    const gone = await signInData(cfg, { contractId: decodeContractAddress(w.account), credentialId: a2.credentialId });
    expect(gone.state === 'ready' && gone.rules.length).toBe(0);

    // The recovery code finds the wallet and moves money out.
    const found = await findWalletByRecoveryCode(cfg, w.recovery.words);
    if (found.state !== 'found') throw new Error(found.state);
    expect(found.wallet.view.passkeys.map((p) => p.kind)).toEqual(['ml-dsa-passkey']);
    const recoverPayer = softwareFeePayer(w.plan.feeAccount, found.keys.backup.secretKey);
    const out = await prepareRecoveryTransfer(cfg, { found, feePayer: recoverPayer, to, amount: XLM });
    await confirm(out.record, recoverPayer);
  });

  it('creates with ML-DSA-44, and the recovery code adds an ML-DSA-65 passkey', async () => {
    const w = await settledTestWallet(5n * XLM, { mlDsa: 'ML-DSA-44' });
    await fundWallet(w.account, 2n * XLM);
    const found = await findWalletByRecoveryCode(cfg, w.recovery.words);
    if (found.state !== 'found') throw new Error(found.state);
    const a = new SoftMlDsaAuthenticator({ seed: new Uint8Array(32).fill(0x31), credentialId: new Uint8Array(189).fill(0x32), param: 'ML-DSA-65' });
    const p: PasskeyPublicKeys = { publicKey: a.key, feePublicKey: deriveFeeKeyPair(a.prf(PRF_INPUT), decodeContractAddress(w.account)).publicKey, credentialId: a.credentialId };
    const payer = softwareFeePayer(w.plan.feeAccount, found.keys.backup.secretKey);
    const add = await prepareAddPasskey(cfg, { feePayer: payer, authorization: recoveryAuthorization(found), name: 'manatee#02', passkey: p });
    await confirm(add.record, payer);
    expect(await checkPasskeyRule(cfg, { account: w.account, passkey: p })).toMatchObject({ state: 'ok' });
  });
});
