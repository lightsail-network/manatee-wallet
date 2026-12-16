import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  type AuthEntry,
  type ContextRule,
  type Signer,
  ManateeError,
  NETWORK_PASSPHRASE,
  accountView,
  addPasskeyRuleOp,
  authDigest,
  authDigestPreimage,
  base64Encode,
  buildMlDsaKeyData,
  bytesToHex,
  classifyRule,
  completeAuthEntry,
  countInvocations,
  createWalletOps,
  deployMessage,
  ed25519KeyPairFromSeed,
  ed25519Verify,
  encodeAccountAddress,
  encodeAuthEntry,
  encodeContractAddress,
  encodeScVal,
  expectStruct,
  hardeningSigner,
  mlDsaAuthSigData,
  mlDsaKeyPairFromSeed,
  mlDsaSigData,
  mlDsaVerifyAuthDigest,
  networkId,
  opToScVal,
  passkeyRuleName,
  passkeySigner,
  prepareAuthEntry,
  protectionOffStep1Ops,
  protectionOffStep2Ops,
  protectionOnStep1Ops,
  protectionOnStep2Ops,
  recoveryIndexMessage,
  recoverySigner,
  removeRuleOps,
  renameRuleOps,
  replaceRecoveryOps,
  rulesForCredential,
  rulesFromPages,
  sameRuleForEveryInvocation,
  scAddressFromStrKey,
  scvU32,
  scvVoid,
  signaturePayload,
  walletAddress,
  walletDeployment,
} from '../src/index.ts';
import { SoftAuthenticator } from '../testing/soft-authenticator.ts';

const C = (b: number) => encodeContractAddress(new Uint8Array(32).fill(b));
const contracts = { p256Verifier: C(0x44), mlDsaVerifier: C(0x33), recoveryIndex: C(0x11) };
const verifiers = { p256: contracts.p256Verifier, mlDsa: contracts.mlDsaVerifier };
const account = C(0x77);
const passkey = new SoftAuthenticator({
  secretKey: new Uint8Array(32).fill(7),
  credentialId: new Uint8Array(20).fill(0xc1),
});
const passkeyKeys = {
  publicKey: { algorithm: 'P-256' as const, bytes: passkey.publicKey },
  feePublicKey: new Uint8Array(32).fill(0xfe),
  credentialId: passkey.credentialId,
};
const hardening = mlDsaKeyPairFromSeed(new Uint8Array(32).fill(1));
const hardeningHash = sha256(hardening.publicKey);
const recoveryKey = mlDsaKeyPairFromSeed(new Uint8Array(32).fill(2));
const recoveryKeys = {
  publicKey: recoveryKey.publicKey,
  backupFeeSignerPublicKey: new Uint8Array(32).fill(0xbb),
  feeAccountPublicKey: passkeyKeys.feePublicKey,
};

const rule = (id: number, signers: Signer[], extra: Partial<ContextRule> = {}): ContextRule => ({
  id,
  contextType: { type: 'Default' },
  name: `r${id}`,
  signers,
  signerIds: signers.map((_, i) => i),
  policies: [],
  policyIds: [],
  validUntil: null,
  ...extra,
});

describe('authorisation', () => {
  const unsigned = (address = account, nonce = 5n): AuthEntry => ({
    credentials: {
      type: 'address',
      address: scAddressFromStrKey(address),
      nonce,
      signatureExpirationLedger: 0,
      signature: scvVoid,
    },
    rootInvocation: {
      function: {
        type: 'contractFn',
        contract: scAddressFromStrKey(account),
        functionName: 'batch',
        args: [scvU32(1)],
      },
      subInvocations: [
        {
          function: { type: 'contractFn', contract: scAddressFromStrKey(C(1)), functionName: 'f', args: [] },
          subInvocations: [],
        },
      ],
    },
  });
  const opts = {
    networkPassphrase: NETWORK_PASSPHRASE.testnet,
    account,
    signatureExpirationLedger: 1234,
    contextRuleIds: [0, 0],
    expectedInvocation: unsigned().rootInvocation,
  };

  it('computes the digest from the payload and the rule ids', () => {
    const p = prepareAuthEntry(unsigned(), opts);
    const payload = signaturePayload({
      networkId: networkId(opts.networkPassphrase),
      nonce: 5n,
      signatureExpirationLedger: 1234,
      invocation: unsigned().rootInvocation,
    });
    expect(p.signaturePayload).toEqual(payload);
    expect(p.digest).toEqual(
      sha256(encodeScVal(authDigestPreimage({ account, contextRuleIds: [0, 0], signaturePayload: payload }))),
    );
    expect(p.digest).toEqual(authDigest({ account, contextRuleIds: [0, 0], signaturePayload: payload }));
    // The preimage is the struct {account, context_rule_ids, signature_payload}.
    expect(
      Object.keys(
        expectStruct(
          authDigestPreimage({ account, contextRuleIds: [1], signaturePayload: payload }),
          ['account', 'context_rule_ids', 'signature_payload'] as const,
          'p',
        ),
      ),
    ).toHaveLength(3);
    // The rule ids are part of what is signed.
    expect(authDigest({ account, contextRuleIds: [0, 1], signaturePayload: payload })).not.toEqual(p.digest);
    expect(p.entry.credentials.type === 'address' && p.entry.credentials.signatureExpirationLedger).toBe(
      1234,
    );
  });

  it('accepts the entry as bytes or base64', () => {
    const a = prepareAuthEntry(unsigned(), opts);
    expect(prepareAuthEntry(encodeAuthEntry(unsigned()), opts).digest).toEqual(a.digest);
    expect(prepareAuthEntry(base64Encode(encodeAuthEntry(unsigned())), opts).digest).toEqual(a.digest);
  });

  it('refuses entries it cannot sign correctly', () => {
    expect(() => prepareAuthEntry(unsigned(C(0x78)), opts)).toThrow(ManateeError);
    expect(() => prepareAuthEntry(unsigned(), { ...opts, contextRuleIds: [0] })).toThrow(ManateeError);
    expect(() => prepareAuthEntry({ ...unsigned(), credentials: { type: 'sourceAccount' } }, opts)).toThrow(
      ManateeError,
    );
    expect(() =>
      prepareAuthEntry(unsigned(), { ...opts, account: encodeAccountAddress(new Uint8Array(32)) }),
    ).toThrow(ManateeError);
  });

  it('refuses an entry for another call than the one expected', () => {
    const root = unsigned().rootInvocation;
    if (root.function.type !== 'contractFn') throw new Error('unreachable');
    const other = { ...root, function: { ...root.function, functionName: 'drain' } };
    expect(() => prepareAuthEntry(unsigned(), { ...opts, expectedInvocation: other })).toThrow(/another call/);
    expect(() => prepareAuthEntry(unsigned(), { ...opts, expectedInvocation: { ...root, subInvocations: [] } })).toThrow(/another call/);
  });

  it('puts the AuthPayload into the entry', () => {
    const p = prepareAuthEntry(unsigned(), opts);
    const signed = completeAuthEntry(p, [
      { signer: passkeySigner(contracts, passkeyKeys), sigData: new Uint8Array([1]) },
      {
        signer: hardeningSigner(contracts, hardeningHash),
        sigData: mlDsaAuthSigData(hardening, p.digest),
      },
    ]);
    if (signed.credentials.type !== 'address') throw new Error();
    const s = expectStruct(
      signed.credentials.signature,
      ['context_rule_ids', 'signers'] as const,
      'AuthPayload',
    );
    expect(s.signers.type === 'map' && s.signers.value?.length).toBe(2);
    expect(() => completeAuthEntry(p, [])).toThrow(ManateeError);
  });

  it('counts rule ids per invocation', () => {
    expect(sameRuleForEveryInvocation(unsigned().rootInvocation, 3)).toEqual([3, 3]);
    expect(countInvocations(unsigned().rootInvocation)).toBe(2);
  });
});

describe('ML-DSA sig_data', () => {
  it('is public_key || signature and verifies', () => {
    const digest = new Uint8Array(32).fill(9);
    const sigData = mlDsaAuthSigData(recoveryKey, digest);
    expect(sigData).toHaveLength(7219);
    expect(sigData.subarray(0, 2592)).toEqual(recoveryKey.publicKey);
    expect(mlDsaVerifyAuthDigest(sigData.subarray(2592), digest, recoveryKey.publicKey)).toBe(true);
    expect(mlDsaAuthSigData(recoveryKey, digest, { deterministic: true })).toEqual(
      mlDsaAuthSigData(recoveryKey, digest, { deterministic: true }),
    );
  });

  it('refuses parts of different parameter sets', () => {
    const k44 = mlDsaKeyPairFromSeed(new Uint8Array(32), 'ML-DSA-44');
    expect(mlDsaSigData(k44.publicKey, new Uint8Array(2420))).toHaveLength(3732);
    expect(() => mlDsaSigData(k44.publicKey, new Uint8Array(4627))).toThrow(ManateeError);
    expect(() => mlDsaSigData(new Uint8Array(100), new Uint8Array(2420))).toThrow(ManateeError);
  });
});

describe('classification', () => {
  const pk = passkeySigner(contracts, passkeyKeys);
  const hk = hardeningSigner(contracts, hardeningHash);
  const rk = recoverySigner(contracts, recoveryKeys);

  it('builds the hardening signer from the key’s hash: the key_data the key itself gives', () => {
    expect(hk).toEqual({ type: 'External', verifier: contracts.mlDsaVerifier, keyData: buildMlDsaKeyData({ role: 'hardening', publicKey: hardening.publicKey }) });
    expect(() => hardeningSigner(contracts, hardening.publicKey)).toThrow(ManateeError);
  });

  it('recognises the three shapes the wallet creates', () => {
    expect(classifyRule(rule(0, [pk]), verifiers).kind).toBe('p256');
    expect(classifyRule(rule(1, [pk, hk]), verifiers).kind).toBe('p256-hardened');
    expect(classifyRule(rule(1, [hk, pk]), verifiers).kind).toBe('p256-hardened');
    const r = classifyRule(rule(2, [rk]), verifiers);
    expect(r.kind).toBe('recovery');
    if (r.kind === 'recovery') {
      expect(r.feeAccountPublicKey).toEqual(recoveryKeys.feeAccountPublicKey);
      expect(r.publicKeyHash).toEqual(sha256(recoveryKey.publicKey));
    }
  });

  it('makes everything else custom', () => {
    const reason = (r: ContextRule) => {
      const c = classifyRule(r, verifiers);
      return c.kind === 'custom' ? c.reason : c.kind;
    };
    expect(reason(rule(0, [pk], { contextType: { type: 'CallContract', contract: C(9) } }))).toBe(
      'context-type',
    );
    expect(reason(rule(0, [pk], { validUntil: 10 }))).toBe('expiry');
    expect(reason(rule(0, [pk], { policies: [C(5)], policyIds: [0] }))).toBe('policies');
    expect(reason(rule(0, []))).toBe('signer-count');
    expect(reason(rule(0, [pk, hk, rk]))).toBe('signer-count');
    expect(reason(rule(0, [pk, rk]))).toBe('role');
    expect(reason(rule(0, [hk]))).toBe('role');
    expect(reason(rule(0, [{ type: 'Delegated', address: C(3) }]))).toBe('delegated-signer');
    expect(reason(rule(0, [{ ...pk, verifier: C(0x45) } as Signer]))).toBe('unknown-verifier');
    expect(
      reason(
        rule(0, [{ ...pk, keyData: (pk as { keyData: Uint8Array }).keyData.subarray(0, 97) } as Signer]),
      ),
    ).toBe('key-data');
    const k65 = mlDsaKeyPairFromSeed(new Uint8Array(32), 'ML-DSA-65');
    expect(reason(rule(0, [pk, { type: 'External', verifier: contracts.mlDsaVerifier, keyData: buildMlDsaKeyData({ role: 'hardening', publicKey: k65.publicKey }) }]))).toBe('parameter-set');
  });
});

describe('account view', () => {
  const pk = passkeySigner(contracts, passkeyKeys);
  const hk = hardeningSigner(contracts, hardeningHash);
  const rk = recoverySigner(contracts, recoveryKeys);

  it('reads passkeys, recovery and the fee account, and the weakest level', () => {
    const view = accountView([rule(1, [rk]), rule(0, [pk])], verifiers);
    expect(view.rules.map((r) => r.rule.id)).toEqual([0, 1]);
    expect(view.protection).toBe('classical');
    expect(view.feeAccount?.address).toBe(encodeAccountAddress(passkeyKeys.feePublicKey));
    expect(view.backupFeeSigners).toEqual([recoveryKeys.backupFeeSignerPublicKey]);
    expect(accountView([rule(0, [pk, hk]), rule(1, [rk])], verifiers).protection).toBe('post-quantum');
    expect(
      accountView([rule(0, [pk, hk]), rule(1, [rk]), rule(2, [pk], { validUntil: 5 })], verifiers).protection,
    ).toBe('unknown');
    expect(accountView([], verifiers).protection).toBe('unknown');
  });

  it('flags recovery rules that disagree on the fee account', () => {
    const other = recoverySigner(contracts, {
      ...recoveryKeys,
      feeAccountPublicKey: new Uint8Array(32).fill(1),
    });
    const view = accountView([rule(0, [rk]), rule(1, [other])], verifiers);
    expect(view.feeAccount).toBeNull();
    expect(view.feeAccountConflict).toBe(true);
    expect(accountView([rule(0, [pk])], verifiers).feeAccount).toBeNull();
  });

  it('finds the rules of a credential, two while a switch is half done', () => {
    const view = accountView([rule(0, [pk]), rule(1, [rk]), rule(2, [pk, hk])], verifiers);
    expect(rulesForCredential(view, passkey.credentialId).map((r) => r.rule.id)).toEqual([0, 2]);
    expect(rulesForCredential(view, new Uint8Array(20))).toEqual([]);
  });

  it('chains pages', () => {
    const page = (rules: ContextRule[], nextId: number, endId: number) => ({ rules, nextId, endId });
    const r0 = rule(0, [pk]);
    const r3 = rule(3, [rk]);
    expect(
      rulesFromPages([
        { startId: 0, page: page([r0], 2, 4) },
        { startId: 2, page: page([r3], 4, 4) },
      ]),
    ).toEqual([r0, r3]);
    expect(() => rulesFromPages([{ startId: 1, page: page([], 4, 4) }])).toThrow(ManateeError);
    expect(() => rulesFromPages([{ startId: 0, page: page([r0], 2, 4) }])).toThrow(ManateeError); // stops early
    expect(() =>
      rulesFromPages([
        { startId: 0, page: page([r3], 2, 4) },
        { startId: 2, page: page([], 4, 4) },
      ]),
    ).toThrow(ManateeError);
  });
});

describe('standard batches', () => {
  const lookupSeed = new Uint8Array(32).fill(0x5a);

  it('creates a wallet: passkey rule, recovery rule, index registration', () => {
    const ops = createWalletOps({
      contracts,
      account,
      passkey: passkeyKeys,
      recovery: recoveryKeys,
      lookupSecretKey: lookupSeed,
    });
    expect(ops.map((o) => o.op)).toEqual(['AddRule', 'AddRule', 'Call']);
    const [p, r, call] = ops;
    expect(p!.op === 'AddRule' && [p!.name, classifyRule(rule(0, [...p!.signers]), verifiers).kind]).toEqual([
      'manatee#01',
      'p256',
    ]);
    expect(r!.op === 'AddRule' && [r!.name, classifyRule(rule(1, [...r!.signers]), verifiers).kind]).toEqual([
      'recovery',
      'recovery',
    ]);
    if (call!.op !== 'Call') throw new Error();
    expect([call!.contract, call!.fn]).toEqual([contracts.recoveryIndex, 'register']);
    const [lookupPk, acct, sig] = call!.args;
    const lookup = ed25519KeyPairFromSeed(lookupSeed);
    expect(lookupPk).toEqual({ type: 'bytes', value: lookup.publicKey });
    expect(acct?.type).toBe('address');
    expect(
      sig?.type === 'bytes' &&
        ed25519Verify(sig.value, recoveryIndexMessage(contracts.recoveryIndex, account), lookup.publicKey),
    ).toBe(true);
  });

  it('creates a wallet whose rule 0 is hardened, given the hardening key', () => {
    const ops = createWalletOps({ contracts, account, passkey: passkeyKeys, recovery: recoveryKeys, lookupSecretKey: lookupSeed, hardeningKeyHash: hardeningHash });
    expect(ops.map((o) => o.op)).toEqual(['AddRule', 'AddRule', 'Call']);
    const [p, r] = ops;
    if (p!.op !== 'AddRule' || r!.op !== 'AddRule') throw new Error();
    expect(p!.signers).toEqual([passkeySigner(contracts, passkeyKeys), hardeningSigner(contracts, hardeningHash)]);
    expect([p!.name, classifyRule(rule(0, [...p!.signers]), verifiers).kind]).toEqual(['manatee#01', 'p256-hardened']);
    expect(classifyRule(rule(1, [...r!.signers]), verifiers).kind).toBe('recovery');
    // The same as protection's two-signer rule.
    expect(p).toEqual(protectionOnStep1Ops({ contracts, name: 'manatee#01', passkey: passkeyKeys, hardeningKeyHash: hardeningHash })[0]);
  });

  it('builds the other batches', () => {
    expect(removeRuleOps(3)).toEqual([{ op: 'RemoveRule', ruleId: 3 }]);
    expect(renameRuleOps(0, 'phone')).toEqual([{ op: 'RenameRule', ruleId: 0, name: 'phone' }]);
    const replace = replaceRecoveryOps({
      contracts,
      account,
      oldRuleId: 1,
      recovery: recoveryKeys,
      lookupSecretKey: lookupSeed,
    });
    expect(replace.map((o) => o.op)).toEqual(['AddRule', 'Call', 'RemoveRule']);
    expect(replace[2]).toEqual({ op: 'RemoveRule', ruleId: 1 });
    const on1 = protectionOnStep1Ops({
      contracts,
      name: 'manatee#01',
      passkey: passkeyKeys,
      hardeningKeyHash: hardeningHash,
    });
    expect(on1[0]!.op === 'AddRule' && classifyRule(rule(2, [...on1[0]!.signers]), verifiers).kind).toBe(
      'p256-hardened',
    );
    expect(protectionOnStep2Ops(0)).toEqual([{ op: 'RemoveRule', ruleId: 0 }]);
    const off1 = protectionOffStep1Ops({ contracts, name: 'manatee#01', passkey: passkeyKeys });
    expect(off1[0]!.op === 'AddRule' && classifyRule(rule(3, [...off1[0]!.signers]), verifiers).kind).toBe(
      'p256',
    );
    expect(protectionOffStep2Ops(2)).toEqual([{ op: 'RemoveRule', ruleId: 2 }]);
    expect(
      encodeScVal(opToScVal(addPasskeyRuleOp({ contracts, name: 'manatee#02', passkey: passkeyKeys }))),
    ).toBeInstanceOf(Uint8Array);
    expect(passkeyRuleName(2)).toBe('manatee#02');
    expect(() => passkeyRuleName(0)).toThrow(RangeError);
  });

  it('builds the deployer call', () => {
    const ephemeralSecretKey = new Uint8Array(32).fill(0x42);
    const eph = ed25519KeyPairFromSeed(ephemeralSecretKey);
    const deployer = C(0x22);
    const address = walletAddress(NETWORK_PASSPHRASE.testnet, deployer, eph.publicKey);
    const ops = createWalletOps({
      contracts,
      account: address,
      passkey: passkeyKeys,
      recovery: recoveryKeys,
      lookupSecretKey: lookupSeed,
    });
    const wasmHash = new Uint8Array(32).fill(0xaa);
    const d = walletDeployment({
      networkPassphrase: NETWORK_PASSPHRASE.testnet,
      deployer,
      wasmHash,
      ephemeralSecretKey,
      ops,
    });
    expect(d.address).toBe(address);
    expect(d.digest).toEqual(
      deployMessage({
        deployer,
        ephemeralPublicKey: eph.publicKey,
        wasmHash,
        constructorArgs: d.constructorArgs.map(encodeScVal),
      }),
    );
    expect(ed25519Verify(d.signature, d.digest, eph.publicKey)).toBe(true);
    expect(d.deployArgs.map((a) => a.type)).toEqual(['bytes', 'bytes', 'vec', 'bytes']);
    expect(ephemeralSecretKey).toEqual(new Uint8Array(32).fill(0x42));
    expect(bytesToHex(encodeScVal(d.constructorArgs[0]!))).toBe(
      bytesToHex(encodeScVal({ type: 'vec', value: ops.map(opToScVal) })),
    );
  });

  it('rejects a name that is too long', () => {
    expect(() =>
      opToScVal(addPasskeyRuleOp({ contracts, name: 'x'.repeat(21), passkey: passkeyKeys })),
    ).toThrow(ManateeError);
  });
});
