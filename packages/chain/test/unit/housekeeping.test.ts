import { describe, expect, it } from 'vitest';
import {
  accountView,
  encodeAccountAddress,
  encodeContractAddress,
  mlDsaKeyPairFromSeed,
  passkeySigner,
  recoverySigner,
  type ContextRule,
  type Signer,
} from '@manatee/core';
import { SoftAuthenticator } from '@manatee/core/testing';
import { type ClassicAccount, feeSignerHousekeeping, feeSignerSteps, recoveryRuleCheck, signerChangeOps } from '../../src/index.ts';

const C = (b: number) => encodeContractAddress(new Uint8Array(32).fill(b));
const contracts = { p256Verifier: C(0x44), mlDsaVerifier: C(0x33), recoveryIndex: C(0x11) };
const verifiers = { p256: contracts.p256Verifier, mlDsa: contracts.mlDsaVerifier };
const pk = (b: number) => new Uint8Array(32).fill(b);
const passkey = (fee: Uint8Array, seed: number): Signer => {
  const a = new SoftAuthenticator({ secretKey: new Uint8Array(32).fill(seed), credentialId: new Uint8Array([seed]) });
  return passkeySigner(contracts, { publicKey: a.key, feePublicKey: fee, credentialId: a.credentialId });
};
const rec = recoverySigner(contracts, { publicKey: mlDsaKeyPairFromSeed(new Uint8Array(32)).publicKey, backupFeeSignerPublicKey: pk(0xbb), feeAccountPublicKey: pk(0xa1) });
const rule = (id: number, signers: Signer[]): ContextRule => ({ id, contextType: { type: 'Default' }, name: `r${id}`, signers, signerIds: [], policies: [], policyIds: [], validUntil: null });
const fee = (masterWeight: number, signers: Uint8Array[]): ClassicAccount => ({
  address: encodeAccountAddress(pk(0xa1)),
  balance: 0n,
  sequence: 0n,
  numSubEntries: signers.length,
  masterWeight,
  thresholds: { low: 0, medium: 0, high: 0 },
  signers: signers.map((publicKey) => ({ publicKey, weight: 1 })),
  otherSignerCount: 0,
  sellingLiabilities: 0n,
  locked: 0n,
  spendable: 0n,
});

describe('feeSignerHousekeeping', () => {
  it('is done when signers match the rules', () => {
    const v = accountView([rule(0, [passkey(pk(0xa1), 1)]), rule(1, [rec])], verifiers);
    expect(feeSignerHousekeeping(v, fee(1, [pk(0xbb)]))).toBeNull();
  });

  it('adds the missing backup signer after creation', () => {
    const v = accountView([rule(0, [passkey(pk(0xa1), 1)]), rule(1, [rec])], verifiers);
    expect(feeSignerHousekeeping(v, fee(1, []))).toEqual({ remove: [], add: [pk(0xbb)] });
  });

  it('removes a fee signer whose rule was never added, and disables the master when the first passkey is gone', () => {
    const v = accountView([rule(1, [rec]), rule(2, [passkey(pk(0xa2), 2)])], verifiers);
    expect(feeSignerHousekeeping(v, fee(1, [pk(0xbb), pk(0xa2), pk(0xa3)]))).toEqual({ remove: [pk(0xa3)], add: [], masterWeight: 0 });
  });
});

describe('fee signers: order, limits and the master key', () => {
  const custom = (id: number): ContextRule => ({
    id,
    contextType: { type: 'Default' },
    name: 'threshold',
    signers: [{ type: 'Delegated', address: C(0x77) }],
    signerIds: [],
    policies: [C(0x66)],
    policyIds: [],
    validUntil: null,
  });

  it('never removes a signer it cannot account for while the account has custom rules; only adds', () => {
    const v = accountView([rule(0, [passkey(pk(0xa1), 1)]), rule(1, [rec]), custom(2)], verifiers);
    expect(feeSignerSteps(v, fee(1, [pk(0xc3)]))).toEqual([{ remove: [], add: [pk(0xbb)] }]);
    expect(feeSignerHousekeeping(v, fee(1, [pk(0xc3), pk(0xbb)]))).toBeNull();
  });

  it('removes first, then adds, each in its own step', () => {
    const v = accountView([rule(0, [passkey(pk(0xa1), 1)]), rule(1, [rec])], verifiers);
    expect(feeSignerSteps(v, fee(1, [pk(0xc3)]))).toEqual([
      { remove: [pk(0xc3)], add: [] },
      { remove: [], add: [pk(0xbb)] },
    ]);
    expect(feeSignerHousekeeping(v, fee(1, [pk(0xc3)]))).toEqual({ remove: [pk(0xc3)], add: [] });
  });

  it('takes the signing key off last, after what it still has to sign', () => {
    const newRec = recoverySigner(contracts, { publicKey: mlDsaKeyPairFromSeed(new Uint8Array(32).fill(1)).publicKey, backupFeeSignerPublicKey: pk(0xbc), feeAccountPublicKey: pk(0xa1) });
    const v = accountView([rule(1, [newRec])], verifiers);
    expect(feeSignerSteps(v, fee(0, [pk(0xbb), pk(0xc3)]), pk(0xbb))).toEqual([
      { remove: [pk(0xc3)], add: [] },
      { remove: [], add: [pk(0xbc)] },
      { remove: [pk(0xbb)], add: [] },
    ]);
  });

  it('adds no more than the 20 signers an account may have', () => {
    const v = accountView(
      [rule(0, [passkey(pk(0xa1), 1)]), rule(1, [rec]), ...Array.from({ length: 3 }, (_, i) => rule(2 + i, [passkey(pk(0x10 + i), 20 + i)])), custom(9)],
      verifiers,
    );
    const others = Array.from({ length: 18 }, (_, i) => pk(0x40 + i));
    const steps = feeSignerSteps(v, fee(1, others));
    expect(steps).toEqual([{ remove: [], add: [pk(0x10), pk(0x11)] }]);
  });

  it('turns the master key on and off by its weight, never as a signer', () => {
    const ops = signerChangeOps({ add: [pk(0xa1)], remove: [pk(0xc3)] }, encodeAccountAddress(pk(0xa1)));
    expect(ops.map((o) => o.toXdrObject().body)).toEqual(signerChangeOps({ remove: [pk(0xc3)], masterWeight: 1 }).map((o) => o.toXdrObject().body));
    const off = signerChangeOps({ remove: [pk(0xa1)] }, encodeAccountAddress(pk(0xa1)));
    expect(off.map((o) => o.toXdrObject().body)).toEqual(signerChangeOps({ masterWeight: 0 }).map((o) => o.toXdrObject().body));
  });
});

describe('fee signers never locked out', () => {
  it('adds before removing when the removals would leave no key that can sign', () => {
    const v = accountView([rule(1, [rec]), rule(2, [passkey(pk(0xa2), 2)])], verifiers);
    // Only the master key is on, and its passkey is gone: add the new keys first.
    expect(feeSignerSteps(v, fee(1, []))).toEqual([
      { remove: [], add: [pk(0xa2), pk(0xbb)] },
      { remove: [], add: [], masterWeight: 0 },
    ]);
  });
});

describe('the recovery rule, checked without the code signing', () => {
  const keys = { publicKey: mlDsaKeyPairFromSeed(new Uint8Array(32)).publicKey, backupFeeSignerPublicKey: pk(0xbb), feeAccountPublicKey: pk(0xa1) };
  const signer = recoverySigner(contracts, keys);
  const base = rule(1, [signer]);

  it('accepts exactly the rule computed for the code', () => {
    expect(recoveryRuleCheck([rule(0, [passkey(pk(0xa1), 1)]), base], contracts, keys)).toEqual({ state: 'ok', ruleId: 1 });
  });

  it('refuses anything else', () => {
    expect(recoveryRuleCheck([], contracts, keys)).toEqual({ state: 'missing' });
    expect(recoveryRuleCheck([base], contracts, { ...keys, backupFeeSignerPublicKey: pk(0xbc) })).toMatchObject({ state: 'different', reason: 'key-data' });
    expect(recoveryRuleCheck([{ ...base, validUntil: 5 }], contracts, keys)).toMatchObject({ reason: 'expiry' });
    expect(recoveryRuleCheck([{ ...base, policies: [C(0x66)] }], contracts, keys)).toMatchObject({ reason: 'policies' });
    expect(recoveryRuleCheck([{ ...base, signers: [signer, passkey(pk(0xa2), 2)] }], contracts, keys)).toMatchObject({ reason: 'signers' });
    expect(recoveryRuleCheck([{ ...base, contextType: { type: 'CallContract', contract: C(0x01) } }], contracts, keys)).toMatchObject({ reason: 'context' });
    expect(recoveryRuleCheck([rule(1, [{ ...signer, verifier: C(0x99) } as typeof signer])], contracts, keys)).toMatchObject({ state: 'different', reason: 'key-data' });
  });
});

describe('fee signers at the 20-signer limit when no key it keeps can sign', () => {
  /** Applies the steps one by one to a model of the account, failing if one would go past 20 signers. */
  function apply(account: ClassicAccount, steps: ReturnType<typeof feeSignerSteps>): ClassicAccount {
    let a = account;
    for (const s of steps) {
      const hex = (k: Uint8Array) => Buffer.from(k).toString('hex');
      const removed = new Set((s.remove ?? []).map(hex));
      const signers = [...a.signers.filter((x) => !removed.has(hex(x.publicKey))), ...(s.add ?? []).map((publicKey) => ({ publicKey, weight: 1 }))];
      expect(signers.length + a.otherSignerCount).toBeLessThanOrEqual(20);
      expect(signers.length + (s.masterWeight ?? a.masterWeight)).toBeGreaterThan(0);
      a = { ...a, signers, masterWeight: s.masterWeight ?? a.masterWeight };
    }
    return a;
  }

  it('makes room before adding, and keeps a key that signs until the end', () => {
    // Twenty stale signers, the master off: only the new backup signer (bb) belongs.
    const stale = Array.from({ length: 20 }, (_, i) => pk(0x10 + i));
    const v = accountView([rule(1, [rec])], verifiers);
    const after = apply(fee(0, stale), feeSignerSteps(v, fee(0, stale)));
    expect(after.signers.map((s) => s.publicKey)).toEqual([pk(0xbb)]);
  });

  it('adds first while there is room', () => {
    const stale = [pk(0x10), pk(0x11)];
    const v = accountView([rule(1, [rec])], verifiers);
    const steps = feeSignerSteps(v, fee(0, stale));
    expect(steps[0]).toEqual({ remove: [], add: [pk(0xbb)] });
    expect(apply(fee(0, stale), steps).signers.map((s) => s.publicKey)).toEqual([pk(0xbb)]);
  });
});
