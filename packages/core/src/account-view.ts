/**
 * The wallet's view of an account: its rules classified against the shapes
 * of section 9 ("Rules the wallet creates"), and what the wallet reads from
 * them. A rule that does not match a shape exactly is `custom`.
 */
import type { ContextRule, RulePage, Signer } from './account.ts';
import { rulePageFromScVal } from './account.ts';
import { equalBytes } from './bytes.ts';
import { ManateeError } from './errors.ts';
import {
  type MlDsaPasskeyKeyData,
  type P256PasskeyKeyData,
  type ParsedMlDsaKeyData,
  parseMlDsaKeyData,
  parseMlDsaPasskeyKeyData,
  parsePasskeyKeyData,
} from './key-data.ts';
import { encodeAccountAddress } from './strkey.ts';
import { decodeScVal } from './xdr/scval.ts';

/** The verifier contracts the wallet knows, as `C…` addresses. */
export interface KnownVerifiers {
  readonly p256: string;
  readonly mlDsa: string;
  /** The ML-DSA passkey verifier, where the network has one. Without it, ML-DSA passkey rules are custom. */
  readonly mlDsaPasskey?: string;
}

export type RuleKind = 'p256' | 'p256-hardened' | 'ml-dsa-passkey' | 'recovery' | 'custom';

/** Why a rule is custom: the first check it failed. */
export type CustomReason =
  | 'context-type'
  | 'expiry'
  | 'policies'
  | 'signer-count'
  | 'delegated-signer'
  | 'unknown-verifier'
  | 'key-data'
  | 'parameter-set'
  | 'role';

export type ClassifiedRule =
  | { readonly kind: 'p256'; readonly rule: ContextRule; readonly passkey: P256PasskeyKeyData }
  | {
      readonly kind: 'p256-hardened';
      readonly rule: ContextRule;
      readonly passkey: P256PasskeyKeyData;
      /** `sha256` of the hardening key's ML-DSA-87 public key. */
      readonly hardeningKeyHash: Uint8Array;
    }
  /** A passkey whose own key is ML-DSA: one signer on the ML-DSA passkey verifier. Its key is in the registry. */
  | { readonly kind: 'ml-dsa-passkey'; readonly rule: ContextRule; readonly passkey: MlDsaPasskeyKeyData }
  | {
      readonly kind: 'recovery';
      readonly rule: ContextRule;
      /** `sha256` of the recovery signing key's ML-DSA-87 public key. */
      readonly publicKeyHash: Uint8Array;
      readonly backupFeeSignerPublicKey: Uint8Array;
      readonly feeAccountPublicKey: Uint8Array;
    }
  | { readonly kind: 'custom'; readonly rule: ContextRule; readonly reason: CustomReason };

export type PasskeyRule = Extract<ClassifiedRule, { kind: 'p256' | 'p256-hardened' | 'ml-dsa-passkey' }>;
export type RecoveryRule = Extract<ClassifiedRule, { kind: 'recovery' }>;
export type CustomRule = Extract<ClassifiedRule, { kind: 'custom' }>;

type External = Extract<Signer, { type: 'External' }>;
type SignerMatch =
  | { readonly kind: 'passkey'; readonly passkey: P256PasskeyKeyData }
  | { readonly kind: 'ml-dsa-passkey'; readonly passkey: MlDsaPasskeyKeyData }
  | { readonly kind: 'ml-dsa'; readonly key: ParsedMlDsaKeyData }
  | { readonly kind: 'none'; readonly reason: CustomReason };

function matchSigner(signer: Signer, verifiers: KnownVerifiers): SignerMatch {
  if (signer.type !== 'External') return { kind: 'none', reason: 'delegated-signer' };
  const s: External = signer;
  if (s.verifier === verifiers.p256) {
    try {
      return { kind: 'passkey', passkey: parsePasskeyKeyData(s.keyData) };
    } catch {
      return { kind: 'none', reason: 'key-data' };
    }
  }
  if (verifiers.mlDsaPasskey !== undefined && verifiers.mlDsaPasskey !== '' && s.verifier === verifiers.mlDsaPasskey) {
    try {
      return { kind: 'ml-dsa-passkey', passkey: parseMlDsaPasskeyKeyData(s.keyData) };
    } catch {
      return { kind: 'none', reason: 'key-data' };
    }
  }
  if (s.verifier === verifiers.mlDsa) {
    try {
      const key = parseMlDsaKeyData(s.keyData);
      // The wallet derives ML-DSA-87 keys only (sections 2 and 3).
      if (key.param !== 'ML-DSA-87') return { kind: 'none', reason: 'parameter-set' };
      return { kind: 'ml-dsa', key };
    } catch {
      return { kind: 'none', reason: 'key-data' };
    }
  }
  return { kind: 'none', reason: 'unknown-verifier' };
}

export function classifyRule(rule: ContextRule, verifiers: KnownVerifiers): ClassifiedRule {
  const custom = (reason: CustomReason): CustomRule => ({ kind: 'custom', rule, reason });
  if (rule.contextType.type !== 'Default') return custom('context-type');
  if (rule.validUntil !== null) return custom('expiry');
  if (rule.policies.length > 0 || rule.policyIds.length > 0) return custom('policies');
  if (rule.signers.length < 1 || rule.signers.length > 2) return custom('signer-count');

  const matches = rule.signers.map((s) => matchSigner(s, verifiers));
  for (const m of matches) if (m.kind === 'none') return custom(m.reason);

  if (matches.length === 1) {
    const [m] = matches as [SignerMatch];
    if (m.kind === 'passkey') return { kind: 'p256', rule, passkey: m.passkey };
    if (m.kind === 'ml-dsa-passkey') return { kind: 'ml-dsa-passkey', rule, passkey: m.passkey };
    if (m.kind === 'ml-dsa' && m.key.role === 'recovery') {
      return {
        kind: 'recovery',
        rule,
        publicKeyHash: m.key.publicKeyHash,
        backupFeeSignerPublicKey: m.key.backupFeeSignerPublicKey,
        feeAccountPublicKey: m.key.feeAccountPublicKey,
      };
    }
    return custom('role');
  }

  // Two signers: one P-256 passkey and its hardening key, in either order. An ML-DSA passkey has no hardening.
  if (matches.some((m) => m.kind === 'ml-dsa-passkey')) return custom('signer-count');
  const passkey = matches.find((m) => m.kind === 'passkey');
  const mlDsa = matches.find((m) => m.kind === 'ml-dsa');
  if (passkey?.kind !== 'passkey' || mlDsa?.kind !== 'ml-dsa') return custom('signer-count');
  if (mlDsa.key.role !== 'hardening') return custom('role');
  return { kind: 'p256-hardened', rule, passkey: passkey.passkey, hardeningKeyHash: mlDsa.key.publicKeyHash };
}

/** Weakest first. `unknown` is a custom rule, whose strength the wallet cannot judge. */
export type ProtectionLevel = 'unknown' | 'classical' | 'post-quantum';
const RANK: Readonly<Record<ProtectionLevel, number>> = { unknown: 0, classical: 1, 'post-quantum': 2 };

export function ruleProtection(rule: ClassifiedRule): ProtectionLevel {
  switch (rule.kind) {
    case 'p256':
      return 'classical';
    case 'p256-hardened':
    case 'ml-dsa-passkey':
    case 'recovery':
      return 'post-quantum';
    case 'custom':
      return 'unknown';
  }
}

export interface AccountView {
  readonly rules: readonly ClassifiedRule[];
  readonly passkeys: readonly PasskeyRule[];
  readonly recoveryRules: readonly RecoveryRule[];
  readonly customRules: readonly CustomRule[];
  /** The fee account named by the recovery rule(s); null if there is none or they disagree. */
  readonly feeAccount: { readonly publicKey: Uint8Array; readonly address: string } | null;
  /** True when recovery rules name different fee accounts. */
  readonly feeAccountConflict: boolean;
  /** The backup fee signer of each recovery rule, in rule order. */
  readonly backupFeeSigners: readonly Uint8Array[];
  /** The weakest rule's level; `unknown` for an account without rules. */
  readonly protection: ProtectionLevel;
}

export function accountView(rules: readonly ContextRule[], verifiers: KnownVerifiers): AccountView {
  const classified = [...rules].sort((a, b) => a.id - b.id).map((r) => classifyRule(r, verifiers));
  const passkeys = classified.filter(
    (r): r is PasskeyRule => r.kind === 'p256' || r.kind === 'p256-hardened' || r.kind === 'ml-dsa-passkey',
  );
  const recoveryRules = classified.filter((r): r is RecoveryRule => r.kind === 'recovery');
  const customRules = classified.filter((r): r is CustomRule => r.kind === 'custom');

  const feeKeys: Uint8Array[] = [];
  for (const r of recoveryRules) {
    if (!feeKeys.some((k) => equalBytes(k, r.feeAccountPublicKey))) feeKeys.push(r.feeAccountPublicKey);
  }
  const fee = feeKeys.length === 1 ? (feeKeys[0] as Uint8Array) : null;
  const protection = classified.reduce<ProtectionLevel | null>((weakest, r) => {
    const level = ruleProtection(r);
    return weakest === null || RANK[level] < RANK[weakest] ? level : weakest;
  }, null);

  return {
    rules: classified,
    passkeys,
    recoveryRules,
    customRules,
    feeAccount: fee === null ? null : { publicKey: fee, address: encodeAccountAddress(fee) },
    feeAccountConflict: feeKeys.length > 1,
    backupFeeSigners: recoveryRules.map((r) => r.backupFeeSignerPublicKey),
    protection: protection ?? 'unknown',
  };
}

/**
 * The passkey rules of a credential id, of any algorithm. Two rules for one
 * credential mean a protection switch is half done (the new rule was added,
 * the old one not yet removed); an ML-DSA passkey has one.
 */
export function rulesForCredential(view: AccountView, credentialId: Uint8Array): PasskeyRule[] {
  return view.passkeys.filter((r) => equalBytes(r.passkey.credentialId, credentialId));
}

/** Decodes the XDR of one `RulePage` returned by `get_context_rules`. */
export function decodeRulePage(xdr: Uint8Array): RulePage {
  return rulePageFromScVal(decodeScVal(xdr));
}

/**
 * Collects the rules from consecutive pages, checking that they chain and
 * hide nothing: at least one page; the first starts at 0; each continues
 * from the previous `next_id`, which moves forward and stays within its
 * `end_id`; `end_id` never shrinks; rule ids rise strictly within their page;
 * the last page has `next_id == end_id`. `starts[i]` is the `start_id` of page `i`.
 */
export function rulesFromPages(
  pages: readonly { readonly startId: number; readonly page: RulePage }[],
): ContextRule[] {
  if (pages.length === 0) throw new ManateeError('invalid-value', 'no rule pages');
  const rules: ContextRule[] = [];
  let expected = 0;
  let endId = 0;
  let lastId = -1;
  pages.forEach(({ startId, page }, i) => {
    if (startId !== expected)
      throw new ManateeError('invalid-value', `page ${i} starts at ${startId}, expected ${expected}`);
    if (page.endId < endId) throw new ManateeError('invalid-value', `page ${i}: end_id went down`);
    endId = page.endId;
    if (page.nextId > page.endId) throw new ManateeError('invalid-value', `page ${i}: next_id beyond end_id`);
    const last = i === pages.length - 1;
    if (!last && page.nextId <= startId) throw new ManateeError('invalid-value', `page ${i} does not move forward`);
    for (const rule of page.rules) {
      if (rule.id < startId || rule.id >= page.nextId)
        throw new ManateeError('invalid-value', `rule ${rule.id} outside its page`);
      if (rule.id <= lastId) throw new ManateeError('invalid-value', `rule ${rule.id} out of order or repeated`);
      lastId = rule.id;
      rules.push(rule);
    }
    expected = page.nextId;
    if (last !== (page.nextId === page.endId))
      throw new ManateeError('invalid-value', 'pages do not end where end_id says');
  });
  return rules;
}
