/**
 * Credential types (section 10). The RPC returns SOROBAN_CREDENTIALS_ADDRESS
 * (1); there is no request option to ask for ADDRESS_V2 (2). The wallet signs
 * whatever type it is given, so this test relabels the recorded entry as type
 * 2 before signing, then lets the network check it.
 */
import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk/base';
import { type AuthEntry } from '@manatee/core';
import { nonceState, prepareContractCall, readTokenBalance, recordAuthorization, signEntries, transferCall } from '../../src/index.ts';
import { cfg } from './env.ts';
import { fees } from './fees.ts';
import { XLM, confirm, fundWallet, passkeyAuthorization, settledTestWallet } from './kit.ts';

describe('authorisation credential types', () => {
  it('returns type 1 from simulation, and accepts entries signed as type 2', async () => {
    const w = await settledTestWallet();
    await fundWallet(w.account, 5n * XLM);
    const to = Keypair.random().publicKey();
    const call = transferCall(cfg.nativeToken, w.account, to, 2n * XLM);
    const recorded = await recordAuthorization(cfg, { source: w.feePayer.address, call });
    expect(recorded.map((e) => e.credentials.type)).toEqual(['address']);

    const v2: AuthEntry[] = recorded.map((e) => (e.credentials.type === 'address' ? { ...e, credentials: { ...e.credentials, type: 'addressV2' } } : e));
    const latest = await cfg.rpc.getLatestLedger();
    const { authorization } = passkeyAuthorization(w);
    const signed = await signEntries(cfg, v2, latest.sequence + 60, authorization, { call });
    expect(signed[0]?.credentials.type).toBe('addressV2');
    const prepared = await prepareContractCall(cfg, { feePayer: w.feePayer, call, presignedEntries: signed, label: 'send v2' });
    // The nonce of the signed entry: unused until the transaction, used after.
    const c = signed[0]!.credentials;
    if (c.type === 'sourceAccount') throw new Error('expected address credentials');
    const used = { account: w.account, nonce: c.nonce, expirationLedger: c.signatureExpirationLedger };
    expect(await nonceState(cfg, used)).toBe('unused');
    fees.record('send XLM to new G, passkey, ADDRESS_V2', (await confirm(prepared.record, w.feePayer)).feeCharged, prepared);
    expect(await nonceState(cfg, used)).toBe('used');
    expect(await readTokenBalance(cfg, cfg.nativeToken, to)).toBe(2n * XLM);
  });
});
