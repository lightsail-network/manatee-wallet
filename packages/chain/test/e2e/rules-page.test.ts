/**
 * The worst case for reading rules: an account with many rules of 15 signers
 * each, every signer with 256 bytes of key data (the ML-DSA verifier takes any
 * key data of 32 bytes or more when a signer is added, so no signature is
 * needed). Measures whether a page of 32 rules fails in simulation, and how,
 * and checks that readRules still reads every rule.
 */
import { describe, expect, it } from 'vitest';
import { type Op, type Signer, base64Decode, scvU32, secureRandomBytes } from '@manatee/core';
import { Account, Address, Keypair, Operation, TransactionBuilder, xdr } from '@stellar/stellar-sdk/base';
import { prepareBatch, readRules } from '../../src/index.ts';
import { toSdkScVal } from '../../src/sdk.ts';
import { cfg } from './env.ts';
import { XLM, confirm, passkeyAuthorization, sendFromExchange, settledTestWallet } from './kit.ts';

const BIG_RULES = 34;
const RULES_PER_BATCH = 2;

function bigRule(n: number): Op {
  const signers: Signer[] = Array.from({ length: 15 }, () => ({ type: 'External', verifier: cfg.contracts.mlDsaVerifier, keyData: secureRandomBytes(256) }));
  return { op: 'AddRule', contextType: { type: 'Default' }, name: `big#${n}`, validUntil: null, signers, policies: [] };
}

/** One raw simulation of get_context_rules(start, limit): its error, or what it read and returned. */
async function measure(account: string, start: number, limit: number) {
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), '0'), {
    fee: '100',
    networkPassphrase: cfg.networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({ contractAddress: Address.fromString(account).toScAddress(), functionName: 'get_context_rules', args: [scvU32(start), scvU32(limit)].map(toSdkScVal) }),
        ),
        auth: [],
      }),
    )
    .setTimeout(0)
    .build();
  const sim = await cfg.rpc.simulateTransaction(tx.toXDR());
  if (sim.error !== undefined) return { limit, error: sim.error.split('\n')[0] };
  const data = sim.transactionData ? xdr.SorobanTransactionData.fromXDR(sim.transactionData, 'base64') : null;
  const resources = data?.resources;
  return {
    limit,
    resultBytes: base64Decode(sim.results?.[0]?.xdr ?? '').length,
    readOnlyEntries: resources?.footprint.readOnly.length ?? null,
    readWriteEntries: resources?.footprint.readWrite.length ?? null,
    diskReadBytes: resources?.diskReadBytes ?? null,
    instructions: resources?.instructions ?? null,
  };
}

describe('reading the rules of an account with many large rules', () => {
  it('measures pages of every size, and still reads every rule', async () => {
    const w = await settledTestWallet();
    await sendFromExchange(w.plan.feeAccount, 2000n * XLM, false);
    const { authorization } = passkeyAuthorization(w);
    for (let n = 0; n < BIG_RULES; n += RULES_PER_BATCH) {
      const ops = Array.from({ length: Math.min(RULES_PER_BATCH, BIG_RULES - n) }, (_, i) => bigRule(n + i));
      const prepared = await prepareBatch(cfg, { feePayer: w.feePayer, authorization, ops, label: 'big rules' });
      await confirm(prepared.record, w.feePayer);
    }
    const results = [];
    for (const limit of [32, 16, 8, 4, 2, 1]) results.push(await measure(w.account, 2, limit));
    console.log(`rule pages of ${BIG_RULES} rules with 15 signers of 256-byte key data:\n${results.map((r) => JSON.stringify(r)).join('\n')}`);

    const rules = await readRules(cfg, w.account);
    expect(rules).toHaveLength(2 + BIG_RULES);
    expect(rules.slice(2).every((r) => r.signers.length === 15)).toBe(true);
  });
});
