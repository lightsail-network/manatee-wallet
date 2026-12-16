/** ML-DSA passkeys in the chain package: config, signatures, rule checks, the registry read. */
import {
  type ContextRule,
  type PasskeyPublicKeys,
  type ScVal,
  PRF_INPUT,
  addPasskeyOps,
  base64Encode,
  decodeScVal,
  encodeContractAddress,
  encodeScVal,
  expectStruct,
  mlDsaKeyPairFromSeed,
  mlDsaPublicKeyHash,
  type Op,
  passkeySigner,
  scvBytes,
} from '@manatee/core';
import { SoftAuthenticator, SoftMlDsaAuthenticator } from '@manatee/core/testing';
import { xdr } from '@stellar/stellar-sdk/base';
import { describe, expect, it } from 'vitest';
import {
  type ChainConfig,
  RegistryKeyMismatchError,
  RpcClient,
  SignerMismatchError,
  configFromNetworkFile,
  passkeyAccountSigner,
  passkeyKeyOf,
  passkeyRuleCheck,
  passkeySignature,
  readRegisteredKey,
  registryKeyLedgerKey,
  supportsMlDsaPasskeys,
  walletContracts,
} from '../../src/index.ts';

const C = (b: number) => encodeContractAddress(new Uint8Array(32).fill(b));
const file = {
  rpcUrl: 'http://localhost:1/rpc',
  networkPassphrase: 'Standalone Network ; February 2017',
  nativeToken: C(9),
  contracts: { deployer: C(1), recoveryIndex: C(2), mlDsaVerifier: C(3), p256Verifier: C(4), accountWasmHash: '00'.repeat(32) },
};
const withMlDsa = { ...file, contracts: { ...file.contracts, mlDsaPasskeyVerifier: C(5), keyRegistry: C(6) } };

const soft = () => new SoftMlDsaAuthenticator({ seed: new Uint8Array(32).fill(7), credentialId: new Uint8Array(16).fill(1) });

describe('config', () => {
  it('supports ML-DSA passkeys only with both contracts', () => {
    const plain = configFromNetworkFile(file);
    expect(supportsMlDsaPasskeys(plain)).toBe(false);
    expect(walletContracts(plain).keyRegistry).toBeUndefined();
    const half = configFromNetworkFile({ ...file, contracts: { ...file.contracts, mlDsaPasskeyVerifier: C(5) } });
    expect(supportsMlDsaPasskeys(half)).toBe(false);
    const full = configFromNetworkFile(withMlDsa);
    expect(supportsMlDsaPasskeys(full)).toBe(true);
    expect(walletContracts(full)).toMatchObject({ mlDsaPasskeyVerifier: C(5), keyRegistry: C(6) });
  });
});

describe('signing with an ML-DSA passkey', () => {
  const cfg = configFromNetworkFile(withMlDsa);
  const a = soft();
  const keys: PasskeyPublicKeys = { publicKey: a.key, feePublicKey: new Uint8Array(32).fill(2), credentialId: a.credentialId };
  const signer = passkeySigner(walletContracts(cfg), keys);
  const digest = new Uint8Array(32).fill(0x33);

  it('puts the key and the raw signature into sig_data', () => {
    const s = passkeySignature(signer, a.assert(digest), a.key);
    const fields = expectStruct(decodeScVal(s.sigData), ['authenticator_data', 'client_data', 'public_key', 'signature'] as const, 'sig');
    expect(fields.public_key).toEqual(scvBytes(a.publicKey));
  });

  it('refuses without the key, with another key, and with an assertion by another passkey', () => {
    expect(() => passkeySignature(signer, a.assert(digest))).toThrow(SignerMismatchError);
    const other = new SoftMlDsaAuthenticator({ seed: new Uint8Array(32).fill(8), credentialId: a.credentialId });
    expect(() => passkeySignature(signer, other.assert(digest), other.key)).toThrow(SignerMismatchError);
    expect(() => passkeySignature(signer, other.assert(digest), a.key)).toThrow(SignerMismatchError);
    const p = new SoftAuthenticator({ secretKey: new Uint8Array(32).fill(3), credentialId: new Uint8Array(4) });
    expect(() => passkeySignature(signer, p.assert(digest), p.key)).toThrow(SignerMismatchError);
  });

  it('refuses hardening for it', () => {
    expect(() =>
      passkeyAccountSigner({ signer, publicKey: a.key, assert: async (c) => a.assert(c), hardening: { signer, contractId: new Uint8Array(32), prf: () => a.prf(PRF_INPUT) } }),
    ).toThrow(SignerMismatchError);
  });

  it('checks the added rule against the computed signer', () => {
    const [, add] = addPasskeyOps({ contracts: walletContracts(cfg), name: 'manatee#02', passkey: keys });
    if (add?.op !== 'AddRule') throw new Error('unreachable');
    const rule = (over: Partial<ContextRule>): ContextRule => ({ id: 4, contextType: add.contextType, name: add.name, signers: add.signers, signerIds: [0], policies: [], policyIds: [], validUntil: null, ...over });
    expect(passkeyRuleCheck([rule({})], walletContracts(cfg), keys)).toEqual({ state: 'ok', ruleId: 4 });
    expect(passkeyRuleCheck([rule({ validUntil: 9 })], walletContracts(cfg), keys)).toEqual({ state: 'different', ruleId: 4, reason: 'expiry' });
    expect(passkeyRuleCheck([], walletContracts(cfg), keys)).toEqual({ state: 'missing' });
  });

  it('checks an added P-256 rule hardened as computed: both signers, in order', () => {
    const contracts = walletContracts(cfg);
    const p = new SoftAuthenticator({ secretKey: new Uint8Array(32).fill(3), credentialId: new Uint8Array(4).fill(1) });
    const p256 = { publicKey: p.key, feePublicKey: new Uint8Array(32).fill(2), credentialId: p.credentialId };
    // From the hashes alone, as an add request carries them.
    const hardening = mlDsaPublicKeyHash(mlDsaKeyPairFromSeed(new Uint8Array(32).fill(11)).publicKey);
    const other = mlDsaPublicKeyHash(mlDsaKeyPairFromSeed(new Uint8Array(32).fill(12)).publicKey);
    const ruleOf = (ops: Op[]): ContextRule => {
      const add = ops.find((o) => o.op === 'AddRule');
      if (add?.op !== 'AddRule') throw new Error('unreachable');
      return { id: 5, contextType: add.contextType, name: add.name, signers: add.signers, signerIds: [0, 1], policies: [], policyIds: [], validUntil: null };
    };
    const hardened = ruleOf(addPasskeyOps({ contracts, name: 'laptop', passkey: p256, hardeningKeyHash: hardening }));
    const plain = ruleOf(addPasskeyOps({ contracts, name: 'laptop', passkey: p256 }));
    expect(passkeyRuleCheck([hardened], contracts, p256, hardening)).toEqual({ state: 'ok', ruleId: 5 });
    expect(passkeyRuleCheck([plain], contracts, p256, hardening)).toEqual({ state: 'different', ruleId: 5, reason: 'signers' });
    expect(passkeyRuleCheck([hardened], contracts, p256)).toEqual({ state: 'different', ruleId: 5, reason: 'signers' });
    expect(passkeyRuleCheck([hardened], contracts, p256, other)).toEqual({ state: 'different', ruleId: 5, reason: 'signers' });
    expect(passkeyRuleCheck([{ ...hardened, signers: [...hardened.signers].reverse() }], contracts, p256, hardening)).toEqual({ state: 'different', ruleId: 5, reason: 'signers' });
  });
});

/** An RPC that answers getLedgerEntries for one key with `val`. */
function registryRpc(cfg: ChainConfig, hash: Uint8Array, val: ScVal | null): ChainConfig {
  const key = registryKeyLedgerKey(cfg.contracts.keyRegistry as string, hash);
  const entry =
    val === null
      ? []
      : [
          {
            key,
            xdr: (xdr.LedgerEntryData as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } })
              .fromXdrObject({
                type: 6,
                contractData: {
                  ext: { v: 0 },
                  contract: { type: 1, contractId: new Uint8Array(32).fill(6) },
                  key: (xdr.LedgerKey.fromXDR(key, 'base64').toXdrObject() as unknown as { contractData: { key: unknown } }).contractData.key,
                  durability: 1,
                  val: xdr.ScVal.fromXDR(base64Encode(encodeScVal(val)), 'base64').toXdrObject(),
                },
              })
              .toXDR('base64'),
            lastModifiedLedgerSeq: 10,
            liveUntilLedgerSeq: 0,
          },
        ];
  const fetch = async (_url: string, init: { body: string }) => {
    const req = JSON.parse(init.body) as { id: number; method: string };
    const result = req.method === 'getLedgerEntries' ? { entries: entry, latestLedger: 100 } : null;
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }));
  };
  return { ...cfg, rpc: new RpcClient({ url: 'http://localhost:1/rpc', fetch }) };
}

describe('reading the key registry', () => {
  const cfg = configFromNetworkFile(withMlDsa);
  const a = soft();
  const hash = mlDsaPublicKeyHash(a.publicKey);

  it('returns an archived key, checked against its hash', async () => {
    const r = await readRegisteredKey(registryRpc(cfg, hash, scvBytes(a.publicKey)), hash);
    expect(r).toMatchObject({ state: 'archived' });
    if (r.state !== 'missing') expect(r.value).toEqual(a.publicKey);
    expect(await readRegisteredKey(registryRpc(cfg, hash, null), hash)).toEqual({ state: 'missing' });
  });

  it('refuses bytes that are not the key', async () => {
    const other = soft().publicKey.slice();
    other[0]! ^= 1;
    await expect(readRegisteredKey(registryRpc(cfg, hash, scvBytes(other)), hash)).rejects.toThrow(RegistryKeyMismatchError);
    await expect(readRegisteredKey(registryRpc(cfg, hash, scvBytes(new Uint8Array(5))), hash)).rejects.toThrow(RegistryKeyMismatchError);
  });

  it('gives sign-in the key, or says why not, never "removed"', async () => {
    const keys: PasskeyPublicKeys = { publicKey: a.key, feePublicKey: new Uint8Array(32).fill(2), credentialId: a.credentialId };
    const signer = passkeySigner(walletContracts(cfg), keys);
    if (signer.type !== 'External') throw new Error('unreachable');
    const rule = {
      kind: 'ml-dsa-passkey' as const,
      rule: { id: 0, contextType: { type: 'Default' as const }, name: 'manatee#01', signers: [signer], signerIds: [0], policies: [], policyIds: [], validUntil: null },
      passkey: { algorithm: 'ML-DSA-87' as const, publicKeyHash: hash, feePublicKey: keys.feePublicKey, credentialId: a.credentialId },
    };
    expect(await passkeyKeyOf(registryRpc(cfg, hash, scvBytes(a.publicKey)), [rule])).toEqual({ state: 'ok', publicKey: a.key });
    expect(await passkeyKeyOf(registryRpc(cfg, hash, null), [rule])).toEqual({ state: 'not-registered' });
    const other = a.publicKey.slice();
    other[1]! ^= 1;
    expect(await passkeyKeyOf(registryRpc(cfg, hash, scvBytes(other)), [rule])).toEqual({ state: 'different-key' });
    expect(await passkeyKeyOf(cfg, [])).toEqual({ state: 'ok', publicKey: null });
    // A key of another parameter set under the rule's hash: not the key either.
    const k65 = new SoftMlDsaAuthenticator({ seed: new Uint8Array(32).fill(9), credentialId: a.credentialId, param: 'ML-DSA-65' }).publicKey;
    const h65 = mlDsaPublicKeyHash(k65);
    const rule65 = { ...rule, passkey: { ...rule.passkey, publicKeyHash: h65 } };
    expect(await passkeyKeyOf(registryRpc(cfg, h65, scvBytes(k65)), [rule65])).toEqual({ state: 'different-key' });
  });
});
