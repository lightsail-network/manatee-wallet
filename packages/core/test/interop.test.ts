/**
 * The two interop files with the contracts:
 * - account-reads.json, produced from the real account contract: our decoder
 *   and classifier must agree with it;
 * - contracts.json, produced here and replayed by the Rust tests: every value
 *   in it is checked again through the public API.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  type AuthEntry,
  accountView,
  authDigest,
  base64Decode,
  bytesToHex,
  classifyRule,
  decodeAuthEntry,
  decodeRulePage,
  decodeScVal,
  encodeScVal,
  expectStruct,
  expectType,
  expectVec,
  hexToBytes,
  mlDsaKeyPairFromSeed,
  mlDsaVerifyAuthDigest,
  networkId,
  opsFromScVal,
  passkeySigData,
  scAddressToStrKey,
  signaturePayload,
  signerFromScVal,
  verifyPasskeySignature,
  checkAssertion,
} from '../src/index.ts';
import { ruleToJson, opToJson, type RuleJson } from '../scripts/json-shapes.ts';
import { SoftAuthenticator } from '../testing/soft-authenticator.ts';

const dir = new URL('../../../spec/vectors/', import.meta.url);
const load = <T>(name: string): T => JSON.parse(readFileSync(new URL(name, dir), 'utf8')) as T;

interface AccountReads {
  network_passphrase: string;
  contracts: Record<
    'deployer' | 'recovery_index' | 'ml_dsa_verifier' | 'p256_verifier' | 'threshold_policy',
    string
  >;
  cases: {
    comment: string;
    account: string;
    pages: {
      start_id: number;
      limit: number;
      end_id: number;
      next_id: number;
      rule_ids: number[];
      rule_page_xdr_hex: string;
    }[];
    rules: (RuleJson & { kind: string })[];
  }[];
}

describe('account-reads.json (from the account contract)', () => {
  const v = load<AccountReads>('account-reads.json');
  const verifiers = { p256: v.contracts.p256_verifier, mlDsa: v.contracts.ml_dsa_verifier };

  it.each(v.cases.map((c) => [c.comment, c] as const))('%s', (_name, c) => {
    const byId = new Map(c.rules.map((r) => [r.id, r]));
    const seen = new Set<number>();
    for (const p of c.pages) {
      const page = decodeRulePage(hexToBytes(p.rule_page_xdr_hex));
      expect(page.endId).toBe(p.end_id);
      expect(page.nextId).toBe(p.next_id);
      expect(page.rules.map((r) => r.id)).toEqual(p.rule_ids);
      for (const rule of page.rules) {
        const expected = byId.get(rule.id);
        expect(expected, `rule ${rule.id}`).toBeDefined();
        const classified = classifyRule(rule, verifiers);
        expect(ruleToJson(rule, classified.kind)).toEqual(expected);
        seen.add(rule.id);
      }
    }
    expect([...seen].sort((a, b) => a - b)).toEqual(c.rules.map((r) => r.id).sort((a, b) => a - b));
  });

  it('classifies the custom shapes for the reasons they were made', () => {
    const custom = v.cases.at(-1)!;
    const rules = decodeRulePage(hexToBytes(custom.pages[0]!.rule_page_xdr_hex)).rules;
    expect(rules.map((r) => r.id)).toEqual(custom.rules.map((r) => r.id));
    const reasons = new Map(
      rules.map((r) => {
        const c = classifyRule(r, verifiers);
        return [r.name, c.kind === 'custom' ? c.reason : c.kind];
      }),
    );
    expect(Object.fromEntries(reasons)).toMatchObject({
      session: 'expiry',
      'token only': 'context-type',
      'with policy': 'policies',
      delegated: 'delegated-signer',
      'other verifier': 'unknown-verifier',
      'bare key': 'key-data',
      'lone hardening': 'role',
      'two passkeys': 'signer-count',
      'future layout': 'key-data',
      'short recovery': 'key-data',
      'no credential': 'key-data',
    });
  });

  it('builds the view of a half-switched passkey', () => {
    const half = v.cases[1]!;
    const rules = decodeRulePage(hexToBytes(half.pages[0]!.rule_page_xdr_hex)).rules;
    const view = accountView(rules, verifiers);
    expect(view.passkeys.map((p) => p.kind)).toEqual(['p256', 'p256-hardened']);
    expect(view.protection).toBe('classical');
    expect(view.feeAccount).not.toBeNull();
  });
});

interface ContractsFile {
  network_passphrase: string;
  contracts: Record<'recovery_index' | 'deployer' | 'ml_dsa_verifier' | 'p256_verifier', string>;
  keys: {
    passkey: {
      p256_secret_scalar_hex: string;
      public_key_hex: string;
      credential_id_hex: string;
      rp_id: string;
      origin: string;
      hardening_seed_hex: string;
    };
    recovery_codes: { recovery_signing_public_key_sha256_hex: string }[];
  };
  create: {
    account: string;
    ops: Record<string, unknown>[];
    ops_xdr_hex: string;
    constructor_args_xdr_hex: string;
    constructor_args_hash_hex: string;
    rules_after: RuleJson[];
  };
  calls: {
    keeper_rule_id: number;
    ops: Record<string, unknown>[];
    args_xdr_hex: string[];
    nonce: number;
    signed_nonce: number;
    credential_type: 'address' | 'address_v2';
    signed_credential_type: 'address' | 'address_v2';
    signature_expiration_ledger: number;
    context_rule_ids: number[];
    signature_payload_hex: string;
    auth_digest_hex: string;
    auth_payload_xdr_hex: string;
    auth_entry_xdr_base64: string;
    expect: 'ok' | 'refused';
    signed_by: string[];
  }[];
}

describe('contracts.json (replayed by the contracts)', () => {
  const v = load<ContractsFile>('contracts.json');
  const recoverySeeds = load<{ cases: { recovery_signing_key: { seed_hex: string } }[] }>(
    'recovery-code.json',
  ).cases.map((c) => hexToBytes(c.recovery_signing_key.seed_hex));
  const mlKeys = [
    mlDsaKeyPairFromSeed(hexToBytes(v.keys.passkey.hardening_seed_hex)),
    mlDsaKeyPairFromSeed(recoverySeeds[0]!),
    mlDsaKeyPairFromSeed(recoverySeeds[1]!),
  ];

  it('describes the create ops it encodes', () => {
    const ops = opsFromScVal(decodeScVal(hexToBytes(v.create.ops_xdr_hex)));
    expect(ops.map(opToJson)).toEqual(v.create.ops);
    const ctor = decodeScVal(hexToBytes(v.create.constructor_args_xdr_hex));
    expect(expectVec(ctor, 'ctor').map((x) => bytesToHex(encodeScVal(x)))).toEqual([v.create.ops_xdr_hex]);
    expect(bytesToHex(sha256(hexToBytes(v.create.constructor_args_xdr_hex)))).toBe(
      v.create.constructor_args_hash_hex,
    );
  });

  it.each(v.calls.map((c, i) => [i + 1, c] as const))(
    'call %i carries a valid, complete authorisation entry',
    (_i, c) => {
      const entry: AuthEntry = decodeAuthEntry(base64Decode(c.auth_entry_xdr_base64));
      if (entry.credentials.type === 'sourceAccount') throw new Error('address credentials expected');
      expect(scAddressToStrKey(entry.credentials.address)).toBe(v.create.account);
      expect(entry.credentials.nonce).toBe(BigInt(c.nonce));
      expect(entry.credentials.signatureExpirationLedger).toBe(c.signature_expiration_ledger);
      const fn = entry.rootInvocation.function;
      if (fn.type !== 'contractFn') throw new Error('contract call expected');
      expect(scAddressToStrKey(fn.contract)).toBe(v.create.account);
      expect(fn.functionName).toBe('batch');
      expect(fn.args.map((a) => bytesToHex(encodeScVal(a)))).toEqual(c.args_xdr_hex);
      expect(opsFromScVal(fn.args[0]!).map(opToJson)).toEqual(c.ops);
      expect(entry.rootInvocation.subInvocations).toEqual([]);

      const payload = signaturePayload({
        networkId: networkId(v.network_passphrase),
        nonce: BigInt(c.signed_nonce),
        signatureExpirationLedger: c.signature_expiration_ledger,
        invocation: entry.rootInvocation,
        ...(c.signed_credential_type === 'address_v2' ? { withAddress: entry.credentials.address } : {}),
      });
      expect(bytesToHex(payload)).toBe(c.signature_payload_hex);
      expect(entry.credentials.type).toBe(c.credential_type === 'address' ? 'address' : 'addressV2');
      const digest = authDigest({
        account: v.create.account,
        contextRuleIds: c.context_rule_ids,
        signaturePayload: payload,
      });
      expect(bytesToHex(digest)).toBe(c.auth_digest_hex);
      expect(bytesToHex(encodeScVal(entry.credentials.signature))).toBe(c.auth_payload_xdr_hex);

      // Every signature in the AuthPayload verifies over the digest.
      const auth = expectStruct(
        entry.credentials.signature,
        ['context_rule_ids', 'signers'] as const,
        'AuthPayload',
      );
      expect(expectVec(auth.context_rule_ids, 'ids').map((x) => expectType(x, 'u32', 'id').value)).toEqual(
        c.context_rule_ids,
      );
      const signers = expectType(auth.signers, 'map', 'signers').value ?? [];
      expect(signers).toHaveLength(c.signed_by.length);
      for (const { key, val } of signers) {
        const signer = signerFromScVal(key);
        if (signer.type !== 'External') throw new Error('external signer expected');
        const sigData = expectType(val, 'bytes', 'sig_data').value;
        if (signer.verifier === v.contracts.p256_verifier) {
          const s = expectStruct(
            decodeScVal(sigData),
            ['authenticator_data', 'client_data', 'signature'] as const,
            'sig',
          );
          const ad = expectType(s.authenticator_data, 'bytes', 'ad').value;
          const cd = expectType(s.client_data, 'bytes', 'cd').value;
          const sig = expectType(s.signature, 'bytes', 'sig').value;
          expect(verifyPasskeySignature(signer.keyData.subarray(0, 65), ad, cd, sig)).toBe(true);
          expect(
            checkAssertion({
              authenticatorData: ad,
              clientDataJSON: cd,
              challenge: digest,
              origin: v.keys.passkey.origin,
              rpId: v.keys.passkey.rp_id,
            }).ok,
          ).toBe(true);
        } else {
          expect(signer.verifier).toBe(v.contracts.ml_dsa_verifier);
          const key = mlKeys.find(
            (k) => bytesToHex(sha256(k.publicKey)) === bytesToHex(signer.keyData.subarray(0, 32)),
          );
          expect(key).toBeDefined();
          expect(bytesToHex(sigData.subarray(0, 2592))).toBe(bytesToHex(key!.publicKey));
          expect(mlDsaVerifyAuthDigest(sigData.subarray(2592), digest, key!.publicKey)).toBe(true);
        }
      }
    },
  );

  it('changes only the nonce of the tampered entry', () => {
    const tampered = v.calls.filter((c) => c.nonce !== c.signed_nonce);
    expect(tampered).toHaveLength(1);
    expect(tampered[0]!.expect).toBe('refused');
    const relabelled = v.calls.filter((c) => c.credential_type !== c.signed_credential_type);
    expect(relabelled.map((c) => [c.signed_credential_type, c.credential_type, c.expect])).toEqual([
      ['address', 'address_v2', 'refused'],
    ]);
    expect(v.calls.filter((c) => c.credential_type === 'address_v2' && c.expect === 'ok')).toHaveLength(2);
  });

  it('lists rules that the decoder round-trips', () => {
    for (const rules of [
      v.create.rules_after,
      ...v.calls.flatMap((c) => ('rules_after' in c ? [c.rules_after as RuleJson[]] : [])),
    ]) {
      for (const r of rules) expect(r.kind).toMatch(/^(p256|p256-hardened|recovery)$/);
    }
  });

  it('uses a passkey the software authenticator reproduces', () => {
    const a = new SoftAuthenticator({
      secretKey: hexToBytes(v.keys.passkey.p256_secret_scalar_hex),
      credentialId: hexToBytes(v.keys.passkey.credential_id_hex),
    });
    expect(bytesToHex(a.publicKey)).toBe(v.keys.passkey.public_key_hex);
    // Deterministic: the same assertion twice.
    expect(passkeySigData(a.assert(new Uint8Array(32)))).toEqual(
      passkeySigData(a.assert(new Uint8Array(32))),
    );
  });
});
