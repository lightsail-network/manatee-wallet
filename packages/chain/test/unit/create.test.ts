/** verifyCreation against a fake RPC. */
import { describe, expect, it } from 'vitest';
import {
  type ContextRule,
  type Op,
  base64Encode,
  bytesToHex,
  contextRuleTypeToScVal,
  createWalletOps,
  ed25519KeyPairFromSeed,
  encodeScVal,
  mlDsaKeyPairFromSeed,
  mlDsaPublicKeyHash,
  opsToScVal,
  scvAddress,
  scvBytes,
  scvOption,
  scvString,
  scvStruct,
  scvU32,
  scvVec,
  signerToScVal,
} from '@manatee/core';
import { SoftAuthenticator, SoftMlDsaAuthenticator } from '@manatee/core/testing';
import { type CreationPlan, registryKeyLedgerKey, verifyCreation, walletContracts } from '../../src/index.ts';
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

describe('verifyCreation with an ML-DSA passkey', () => {
  it("says 'different', reason 'registry', when the registry holds bytes that are not the key", async () => {
    const chain = fakeChain({ contracts: { deployer: randomContract(), recoveryIndex: randomContract(), mlDsaVerifier: randomContract(), p256Verifier: randomContract(), mlDsaPasskeyVerifier: randomContract(), keyRegistry: randomContract() } });
    const account = randomContract();
    const wasmHash = new Uint8Array(32).fill(4);
    chain.contracts.set(account, wasmHash);
    const a = new SoftMlDsaAuthenticator({ seed: new Uint8Array(32).fill(5), credentialId: new Uint8Array(16).fill(6) });
    const lookup = ed25519KeyPairFromSeed(new Uint8Array(32).fill(7));
    const fee = new Uint8Array(32).fill(8);
    const ops: Op[] = createWalletOps({
      contracts: walletContracts(chain.cfg),
      account,
      passkey: { publicKey: a.key, feePublicKey: fee, credentialId: a.credentialId },
      recovery: { publicKey: mlDsaKeyPairFromSeed(new Uint8Array(32).fill(9)).publicKey, backupFeeSignerPublicKey: new Uint8Array(32).fill(10), feeAccountPublicKey: fee },
      lookupSecretKey: lookup.secretKey,
    });
    const rules = ops.flatMap((op) => (op.op === 'AddRule' ? [op] : [])).map(
      (op, id): ContextRule => ({ id, contextType: op.contextType, name: op.name, signers: op.signers, signerIds: [id], policies: [], policyIds: [], validUntil: op.validUntil }),
    );
    const page = scvStruct({ end_id: scvU32(rules.length), next_id: scvU32(rules.length), rules: scvVec(rules.map(ruleToScVal)) });
    chain.simulate = (req) => {
      const index = req.envelope.includes(Buffer.from('get_context_rules').toString('base64').slice(0, 16));
      const xdr = base64Encode(encodeScVal(index ? page : scvAddress(account)));
      return { latestLedger: 1000, results: [{ auth: [], xdr }] };
    };
    const plan = {
      account,
      wasmHash: bytesToHex(wasmHash),
      ops: base64Encode(encodeScVal(opsToScVal(ops))),
      lookupPublicKey: bytesToHex(lookup.publicKey),
    } as unknown as CreationPlan;
    const registry = chain.cfg.contracts.keyRegistry as string;
    const key = registryKeyLedgerKey(registry, mlDsaPublicKeyHash(a.publicKey));

    // The key, byte for byte: created.
    chain.data.set(key, base64Encode(encodeScVal(scvBytes(a.publicKey))));
    expect((await verifyCreation(chain.cfg, plan)).state).toBe('created');
    // Other bytes under its hash: different, not an error.
    const other = a.publicKey.slice();
    other[0]! ^= 1;
    chain.data.set(key, base64Encode(encodeScVal(scvBytes(other))));
    expect(await verifyCreation(chain.cfg, plan)).toEqual({ state: 'different', reason: 'registry' });
  });
});

describe('verifyCreation with a hardened rule 0', () => {
  /** A chain whose account holds `onChain`'s rules, and a plan made from `planned`. */
  function world() {
    const chain = fakeChain({ contracts: { deployer: randomContract(), recoveryIndex: randomContract(), mlDsaVerifier: randomContract(), p256Verifier: randomContract() } });
    const account = randomContract();
    const wasmHash = new Uint8Array(32).fill(4);
    chain.contracts.set(account, wasmHash);
    const a = new SoftAuthenticator({ secretKey: new Uint8Array(32).fill(5), credentialId: new Uint8Array(16).fill(6) });
    const lookup = ed25519KeyPairFromSeed(new Uint8Array(32).fill(7));
    const fee = new Uint8Array(32).fill(8);
    const ops = (hardeningKeyHash?: Uint8Array): Op[] =>
      createWalletOps({
        contracts: walletContracts(chain.cfg),
        account,
        passkey: { publicKey: a.key, feePublicKey: fee, credentialId: a.credentialId },
        recovery: { publicKey: mlDsaKeyPairFromSeed(new Uint8Array(32).fill(9)).publicKey, backupFeeSignerPublicKey: new Uint8Array(32).fill(10), feeAccountPublicKey: fee },
        lookupSecretKey: lookup.secretKey,
        hardeningKeyHash,
      });
    const verify = (planned: Op[], onChain: Op[]) => {
      const rules = onChain.flatMap((op) => (op.op === 'AddRule' ? [op] : [])).map(
        (op, id): ContextRule => ({ id, contextType: op.contextType, name: op.name, signers: op.signers, signerIds: op.signers.map((_, j) => id * 2 + j), policies: [], policyIds: [], validUntil: op.validUntil }),
      );
      const page = scvStruct({ end_id: scvU32(rules.length), next_id: scvU32(rules.length), rules: scvVec(rules.map(ruleToScVal)) });
      chain.simulate = (req) => {
        const index = req.envelope.includes(Buffer.from('get_context_rules').toString('base64').slice(0, 16));
        return { latestLedger: 1000, results: [{ auth: [], xdr: base64Encode(encodeScVal(index ? page : scvAddress(account))) }] };
      };
      const plan = { account, wasmHash: bytesToHex(wasmHash), ops: base64Encode(encodeScVal(opsToScVal(planned))), lookupPublicKey: bytesToHex(lookup.publicKey) } as unknown as CreationPlan;
      return verifyCreation(chain.cfg, plan);
    };
    return { ops, verify };
  }
  const hardening = mlDsaPublicKeyHash(mlDsaKeyPairFromSeed(new Uint8Array(32).fill(11)).publicKey);

  it('is created when the chain holds the two-signer rule the plan adds', async () => {
    const w = world();
    const hardened = w.ops(hardening);
    expect((await w.verify(hardened, hardened)).state).toBe('created');
  });

  it("is 'different' at rule 0 when the chain's rule 0 is plain, or hardened with another key", async () => {
    const w = world();
    expect(await w.verify(w.ops(hardening), w.ops())).toEqual({ state: 'different', reason: 'rule 0' });
    expect(await w.verify(w.ops(), w.ops(hardening))).toEqual({ state: 'different', reason: 'rule 0' });
    const other = mlDsaPublicKeyHash(mlDsaKeyPairFromSeed(new Uint8Array(32).fill(12)).publicKey);
    expect(await w.verify(w.ops(hardening), w.ops(other))).toEqual({ state: 'different', reason: 'rule 0' });
  });
});
