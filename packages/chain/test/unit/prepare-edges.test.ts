/** Edge cases of preparing a call and reading rules, each against a fake RPC. */
import { describe, expect, it } from 'vitest';
import {
  type AuthEntry,
  base64Decode,
  base64Encode,
  decodeAuthEntry,
  encodeScVal,
  scAddressFromStrKey,
  scvMap,
  scvSymbol,
  scvU32,
  scvVec,
  scvVoid,
  type PreparedAuthEntry,
} from '@manatee/core';
import { Keypair } from '@stellar/stellar-sdk/base';
import {
  AuthorizationExpiredError,
  FeeAccountMissingError,
  type FetchLike,
  RpcClient,
  type ChainConfig,
  batchCall,
  prepareContractCall,
  prepareRemoveBackupSigner,
  readClassicAccount,
  readRules,
  recordContractCall,
} from '../../src/index.ts';
import { SIGNATURES, fakeChain, fundedFeePayer, randomContract, simResult } from './fake-chain.ts';

function setup() {
  const chain = fakeChain();
  const feePayer = fundedFeePayer(chain);
  const account = randomContract();
  const call = batchCall(account, [], 0);
  const entry = (nonce: bigint): AuthEntry => ({
    credentials: { type: 'address', address: scAddressFromStrKey(account), nonce, signatureExpirationLedger: 0, signature: scvVoid },
    rootInvocation: { function: { type: 'contractFn', contract: scAddressFromStrKey(account), functionName: call.fn, args: call.args }, subInvocations: [] },
  });
  let signed = 0;
  const authorization = { account, ruleId: 0, sign: async () => (signed++, SIGNATURES) };
  return { chain, fee: feePayer.address, feePayer, account, call, entry, authorization, signed: () => signed };
}

describe('the nonce the account signs is its own, never the RPC’s', () => {
  it('replaces the simulated nonce with a random one', async () => {
    const s = setup();
    s.chain.simulate = (req) => (req.auth.length === 0 ? simResult({ auth: [s.entry(7n)] }) : simResult({}));
    const prepared = await prepareContractCall(s.chain.cfg, { feePayer: s.feePayer, call: s.call, authorization: s.authorization, label: 't' });
    const c = decodeAuthEntry(base64Decode(prepared.signedEntries[0]!)).credentials;
    expect(c.type !== 'sourceAccount' && c.nonce).not.toBe(7n);
    expect(c.type !== 'sourceAccount' && c.nonce >= 0n).toBe(true);

    s.chain.simulate = () => simResult({ auth: [s.entry(7n)] });
    const unsigned = await recordContractCall(s.chain.cfg, { source: s.feePayer.address, call: s.call, account: s.account, ruleId: 0 });
    const prep = unsigned.entries.find((e): e is PreparedAuthEntry => 'digest' in e)!;
    expect(prep.entry.credentials.type !== 'sourceAccount' && prep.entry.credentials.nonce).not.toBe(7n);
  });
});

describe('the fee account a call is recorded from', () => {
  it('comes with the recorded call, as it was read once for the simulation', async () => {
    const s = setup();
    s.chain.simulate = () => simResult({ auth: [s.entry(7n)] });
    const record = () => recordContractCall(s.chain.cfg, { source: s.fee, call: s.call, account: s.account, ruleId: 0 });
    const { feeAccount } = await record();
    expect(s.chain.calls.filter((method) => method === 'getLedgerEntries')).toHaveLength(1);
    expect(await readClassicAccount(s.chain.cfg, s.fee)).toMatchObject({ state: 'live', value: feeAccount });
    s.chain.accounts.delete(s.fee);
    await expect(record()).rejects.toBeInstanceOf(FeeAccountMissingError);
  });
});

describe('the first look', () => {
  it('refuses a simulation without a resource fee before anyone signs', async () => {
    const s = setup();
    s.chain.simulate = () => ({ latestLedger: 1000, minResourceFee: 'lots', results: [{ auth: [base64Encode(new Uint8Array(0))].slice(1), xdr: 'AAAAAQ==' }] });
    await expect(prepareContractCall(s.chain.cfg, { feePayer: s.feePayer, call: s.call, label: 't' })).rejects.toThrow(/resource fee/);
  });

  it('refuses an envelope whose last valid ledger is already past (bounds are exclusive)', async () => {
    const s = setup();
    s.chain.simulate = (req) => (req.auth.length === 0 ? simResult({ auth: [s.entry(7n)] }) : simResult({}));
    await expect(prepareContractCall(s.chain.cfg, { feePayer: s.feePayer, call: s.call, authorization: s.authorization, validForLedgers: 1, label: 't' })).rejects.toBeInstanceOf(
      AuthorizationExpiredError,
    );
  });
});

describe('reading rules', () => {
  it('stops at once on a page that does not move forward', async () => {
    let calls = 0;
    const fetch: FetchLike = async (_url, init) => {
      calls++;
      const body = JSON.parse(String(init.body)) as { id: number };
      const page = scvMap([
        { key: scvSymbol('end_id'), val: scvU32(10) },
        { key: scvSymbol('next_id'), val: scvU32(0) },
        { key: scvSymbol('rules'), val: scvVec([]) },
      ]);
      return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { results: [{ xdr: base64Encode(encodeScVal(page)), auth: [] }], latestLedger: 1 } }) };
    };
    const cfg = { rpc: new RpcClient({ url: 'x', fetch }), networkPassphrase: 'Test SDF Network ; September 2015' } as unknown as ChainConfig;
    await expect(readRules(cfg, randomContract())).rejects.toThrow(/forward/);
    expect(calls).toBe(1);
  });
});

describe('prepareRemoveBackupSigner', () => {
  it('refuses another account than the payer’s, and the payer’s own key', async () => {
    const s = setup();
    const other = Keypair.random().publicKey();
    await expect(prepareRemoveBackupSigner(s.chain.cfg, { feePayer: s.feePayer, feeAccount: other, backupSignerPublicKey: new Uint8Array(32).fill(1) })).rejects.toThrow(/fee payer/);
    await expect(prepareRemoveBackupSigner(s.chain.cfg, { feePayer: s.feePayer, feeAccount: s.fee, backupSignerPublicKey: s.feePayer.signerPublicKey })).rejects.toThrow(/own key/);
  });
});

