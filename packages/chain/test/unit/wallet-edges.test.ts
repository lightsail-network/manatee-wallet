/**
 * Edge cases of the wallet: moving the fee account's excess, a send to a
 * contract that is not there, verifying a creation.
 */
import { describe, expect, it } from 'vitest';
import { Keypair, xdr } from '@stellar/stellar-sdk/base';
import {
  checkSend,
  feeAccountStatus,
  fromSdkScVal,
  prepareMoveExcess,
  readClassicAccount,
  recordFee,
  softwareFeePayer,
  verifyCreation,
  type CreationPlan,
} from '../../src/index.ts';
import { fakeChain, randomContract, simResult } from './fake-chain.ts';

const XLM = 10_000_000n;

function setup(balance = 100n * XLM) {
  const chain = fakeChain();
  const fee = Keypair.random();
  chain.accounts.set(fee.publicKey(), { balance, sequence: 10n });
  const feePayer = softwareFeePayer(fee.publicKey(), new Uint8Array(fee.rawSecretKey()));
  return { chain, feePayer, fee };
}

describe('moving the excess', () => {
  it('leaves at least what the fee account keeps, even when the fee comes out higher the second time', async () => {
    const s = setup(10n * XLM);
    let simulations = 0;
    s.chain.simulate = () => simResult({ resourceFee: ++simulations > 2 ? 200_000n : 100_000n });
    const prepared = await prepareMoveExcess(s.chain.cfg, { feePayer: s.feePayer, wallet: randomContract() });
    const account = await readClassicAccount(s.chain.cfg, s.feePayer.address);
    if (prepared === null || account.state !== 'live') throw new Error('expected a move');
    const status = feeAccountStatus(s.chain.cfg, account.value);
    // The amount: the transfer's third argument.
    const body = xdr.Operation.fromXDR(prepared.record.operations[0]!, 'base64').toXdrObject().body as unknown as {
      invokeHostFunctionOp: { hostFunction: { invokeContract: { args: unknown[] } } };
    };
    const amount = fromSdkScVal(xdr.ScVal.fromXdrObject(body.invokeHostFunctionOp.hostFunction.invokeContract.args[2] as never));
    if (amount.type !== 'i128') throw new Error('not an amount');
    expect(account.value.balance - amount.value - recordFee(prepared.record)).toBeGreaterThanOrEqual(status.keep);
  });
});

describe('sending to a contract', () => {
  it('says when no contract is there', async () => {
    const s = setup();
    s.chain.simulate = () => ({ latestLedger: 1000, results: [{ auth: [], xdr: 'AAAACgAAAAAAAAAAAAAAADuaygA=' }] });
    const check = await checkSend(s.chain.cfg, { from: randomContract(), to: randomContract(), amount: XLM });
    expect(check.contractDestination).toBe(true);
    expect(check.contractExists).toBe(false);
  });
});


describe('verifying a creation', () => {
  it('looks at the code before running anything of the contract', async () => {
    const s = setup();
    const account = randomContract();
    s.chain.contracts.set(account, new Uint8Array(32).fill(0xee));
    const plan = { account, wasmHash: '00'.repeat(32), ops: '', lookupPublicKey: '11'.repeat(32) } as unknown as CreationPlan;
    expect(await verifyCreation(s.chain.cfg, plan)).toEqual({ state: 'different', reason: 'code' });
    expect(s.chain.calls).not.toContain('simulateTransaction');
  });
});
