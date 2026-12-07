/** signInData against a fake RPC: what it says is left to do on the fee account. */
import { describe, expect, it } from 'vitest';
import {
  type ContextRule,
  base64Encode,
  contextRuleTypeToScVal,
  decodeContractAddress,
  encodeAccountAddress,
  encodeScVal,
  mlDsaKeyPairFromSeed,
  passkeySigner,
  recoverySigner,
  scvOption,
  scvString,
  scvStruct,
  scvU32,
  scvVec,
  signerToScVal,
} from '@manatee/core';
import { SoftAuthenticator } from '@manatee/core/testing';
import { signInData, walletContracts } from '../../src/index.ts';
import { fakeChain, randomContract } from './fake-chain.ts';

const ruleToScVal = (r: ContextRule) =>
  scvStruct({
    context_type: contextRuleTypeToScVal(r.contextType),
    id: scvU32(r.id),
    name: scvString(r.name),
    policies: scvVec([]),
    policy_ids: scvVec([]),
    signer_ids: scvVec(r.signerIds.map(scvU32)),
    signers: scvVec(r.signers.map(signerToScVal)),
    valid_until: scvOption(null),
  });

describe('signInData', () => {
  it("never puts the signing device's own fee key in the first removal", async () => {
    const chain = fakeChain();
    const account = randomContract();
    chain.contracts.set(account, new Uint8Array(32));
    const contracts = walletContracts(chain.cfg);
    const pk = (b: number) => new Uint8Array(32).fill(b);
    const a = new SoftAuthenticator({ secretKey: pk(7), credentialId: pk(1).subarray(0, 16) });
    // Fee account a1: the first passkey's fee key (its master); backup signer bb; two stale keys, one of them this device's (c1).
    const rules: ContextRule[] = [
      { id: 0, contextType: { type: 'Default' }, name: 'manatee#01', signers: [passkeySigner(contracts, { publicKey: a.key, feePublicKey: pk(0xa1), credentialId: a.credentialId })], signerIds: [0], policies: [], policyIds: [], validUntil: null },
      {
        id: 1,
        contextType: { type: 'Default' },
        name: 'recovery',
        signers: [recoverySigner(contracts, { publicKey: mlDsaKeyPairFromSeed(pk(2)).publicKey, backupFeeSignerPublicKey: pk(0xbb), feeAccountPublicKey: pk(0xa1) })],
        signerIds: [1],
        policies: [],
        policyIds: [],
        validUntil: null,
      },
    ];
    chain.simulate = () => ({
      latestLedger: 1000,
      results: [{ auth: [], xdr: base64Encode(encodeScVal(scvStruct({ end_id: scvU32(2), next_id: scvU32(2), rules: scvVec(rules.map(ruleToScVal)) }))) }],
    });
    chain.accounts.set(encodeAccountAddress(pk(0xa1)), {
      balance: 50_000_000n,
      sequence: 1n,
      signers: [pk(0xbb), pk(0xc1), pk(0xc2)].map((publicKey) => ({ publicKey, weight: 1 })),
    });
    const data = await signInData(chain.cfg, { contractId: decodeContractAddress(account), credentialId: pk(9).subarray(0, 16), feePublicKey: pk(0xc1) });
    if (data.state !== 'ready') throw new Error(data.state);
    expect(data.pendingSignerChange).toEqual({ remove: [pk(0xc2)], add: [] });
  });
});
