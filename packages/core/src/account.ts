/**
 * Section 9: the account's types and operations as contract values.
 *
 * Addresses are strkeys (`G…`, `C…`; decoded values of other kinds come back
 * as `M…`, `B…` or `L…`). Byte fields are Uint8Array.
 */
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { ManateeError } from './errors.ts';
import {
  expectAddress,
  expectArity,
  expectBytes,
  expectEnum,
  expectOption,
  expectStringBytes,
  expectStruct,
  expectSymbol,
  expectType,
  expectU32,
  expectVec,
} from './xdr/expect.ts';
import {
  type ScVal,
  compareScVal,
  scAddressToStrKey,
  scvAddress,
  scvBytes,
  scvEnum,
  scvMap,
  scvOption,
  scvString,
  scvSymbol,
  scvU32,
  scvVec,
} from './xdr/scval.ts';

/** OpenZeppelin `stellar-accounts` 0.8.0 limits, and the account's own. */
export const ACCOUNT_LIMITS = {
  maxOps: 32,
  maxPage: 32,
  maxNameBytes: 20,
  maxSigners: 15,
  maxPolicies: 5,
  maxKeyData: 256,
} as const;

export type Signer =
  | { readonly type: 'External'; readonly verifier: string; readonly keyData: Uint8Array }
  | { readonly type: 'Delegated'; readonly address: string };

export type ContextRuleType =
  | { readonly type: 'Default' }
  | { readonly type: 'CallContract'; readonly contract: string }
  | { readonly type: 'CreateContract'; readonly wasmHash: Uint8Array }
  | { readonly type: 'CreateContractExternalRef'; readonly owner: string; readonly tag: string };

/** A policy to install, with its install parameter (any value). */
export interface PolicyInstall {
  readonly policy: string;
  readonly param: ScVal;
}

export interface ContextRule {
  readonly id: number;
  readonly contextType: ContextRuleType;
  readonly name: string;
  readonly signers: readonly Signer[];
  readonly signerIds: readonly number[];
  readonly policies: readonly string[];
  readonly policyIds: readonly number[];
  readonly validUntil: number | null;
}

export interface RulePage {
  readonly rules: readonly ContextRule[];
  readonly nextId: number;
  readonly endId: number;
}

export type Op =
  | {
      readonly op: 'AddRule';
      readonly contextType: ContextRuleType;
      readonly name: string;
      readonly validUntil: number | null;
      readonly signers: readonly Signer[];
      readonly policies: readonly PolicyInstall[];
    }
  | { readonly op: 'RemoveRule'; readonly ruleId: number }
  | { readonly op: 'AddSigner'; readonly ruleId: number; readonly signer: Signer }
  | { readonly op: 'RemoveSigner'; readonly ruleId: number; readonly signerId: number }
  | { readonly op: 'AddPolicies'; readonly ruleId: number; readonly policies: readonly PolicyInstall[] }
  | { readonly op: 'RemovePolicy'; readonly ruleId: number; readonly policyId: number }
  | { readonly op: 'RenameRule'; readonly ruleId: number; readonly name: string }
  | { readonly op: 'SetValidUntil'; readonly ruleId: number; readonly validUntil: number | null }
  | { readonly op: 'Call'; readonly contract: string; readonly fn: string; readonly args: readonly ScVal[] }
  | { readonly op: 'Upgrade'; readonly wasmHash: Uint8Array };

// ------------------------------------------------------------------ encode

/** A rule name: at most 20 bytes of UTF-8. */
export function ruleName(name: string): ScVal {
  if (utf8ToBytes(name).length > ACCOUNT_LIMITS.maxNameBytes) {
    throw new ManateeError('invalid-value', `rule name longer than ${ACCOUNT_LIMITS.maxNameBytes} bytes`);
  }
  return scvString(name);
}

export function signerToScVal(s: Signer): ScVal {
  if (s.type === 'Delegated') return scvEnum('Delegated', scvAddress(s.address));
  if (s.keyData.length > ACCOUNT_LIMITS.maxKeyData) {
    throw new ManateeError('invalid-length', `key_data longer than ${ACCOUNT_LIMITS.maxKeyData} bytes`);
  }
  return scvEnum('External', scvAddress(s.verifier), scvBytes(s.keyData));
}

export function contextRuleTypeToScVal(t: ContextRuleType): ScVal {
  switch (t.type) {
    case 'Default':
      return scvEnum('Default');
    case 'CallContract':
      return scvEnum('CallContract', scvAddress(t.contract));
    case 'CreateContract':
      if (t.wasmHash.length !== 32) throw new ManateeError('invalid-length', 'wasm hash must be 32 bytes');
      return scvEnum('CreateContract', scvBytes(t.wasmHash));
    case 'CreateContractExternalRef':
      return scvEnum('CreateContractExternalRef', scvAddress(t.owner), scvString(t.tag));
  }
}

/** `Map<Address, Val>`, sorted by address as the host requires. */
export function policiesToScVal(policies: readonly PolicyInstall[]): ScVal {
  return scvMap(policies.map((p) => ({ key: scvAddress(p.policy), val: p.param })));
}

const optionU32 = (v: number | null): ScVal => scvOption(v === null ? null : scvU32(v));

export function opToScVal(op: Op): ScVal {
  switch (op.op) {
    case 'AddRule':
      return scvEnum(
        'AddRule',
        contextRuleTypeToScVal(op.contextType),
        ruleName(op.name),
        optionU32(op.validUntil),
        scvVec(op.signers.map(signerToScVal)),
        policiesToScVal(op.policies),
      );
    case 'RemoveRule':
      return scvEnum('RemoveRule', scvU32(op.ruleId));
    case 'AddSigner':
      return scvEnum('AddSigner', scvU32(op.ruleId), signerToScVal(op.signer));
    case 'RemoveSigner':
      return scvEnum('RemoveSigner', scvU32(op.ruleId), scvU32(op.signerId));
    case 'AddPolicies':
      return scvEnum('AddPolicies', scvU32(op.ruleId), policiesToScVal(op.policies));
    case 'RemovePolicy':
      return scvEnum('RemovePolicy', scvU32(op.ruleId), scvU32(op.policyId));
    case 'RenameRule':
      return scvEnum('RenameRule', scvU32(op.ruleId), ruleName(op.name));
    case 'SetValidUntil':
      return scvEnum('SetValidUntil', scvU32(op.ruleId), optionU32(op.validUntil));
    case 'Call':
      return scvEnum('Call', scvAddress(op.contract), scvSymbol(op.fn), scvVec(op.args));
    case 'Upgrade':
      if (op.wasmHash.length !== 32) throw new ManateeError('invalid-length', 'wasm hash must be 32 bytes');
      return scvEnum('Upgrade', scvBytes(op.wasmHash));
  }
}

/** `Vec<Op>`, at most 32 operations. */
export function opsToScVal(ops: readonly Op[]): ScVal {
  if (ops.length > ACCOUNT_LIMITS.maxOps) {
    throw new ManateeError('invalid-value', `more than ${ACCOUNT_LIMITS.maxOps} operations`);
  }
  return scvVec(ops.map(opToScVal));
}

/** The arguments of `batch(ops, keeper_rule_id)`. */
export function batchArgs(ops: readonly Op[], keeperRuleId: number): [ScVal, ScVal] {
  return [opsToScVal(ops), scvU32(keeperRuleId)];
}

/** The `constructor_args` the deployer passes on: one element, the `Vec<Op>` (section 11). */
export function constructorArgs(ops: readonly Op[]): [ScVal] {
  return [opsToScVal(ops)];
}

// ------------------------------------------------------------------ decode

const addressString = (v: ScVal, what: string): string => scAddressToStrKey(expectAddress(v, what));
/**
 * A name or tag as text. The contract checks only the length, not that the
 * bytes are UTF-8, so other bytes are read as U+FFFD rather than refused:
 * one odd custom rule must not make the whole account unreadable.
 */
declare const TextDecoder: new (label: string, options: { fatal: boolean; ignoreBOM: boolean }) => { decode(bytes: Uint8Array): string };
const lenientUtf8 = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });
const text = (bytes: Uint8Array): string => lenientUtf8.decode(bytes);

export function signerFromScVal(v: ScVal): Signer {
  const { variant, fields } = expectEnum(v, 'Signer');
  if (variant === 'External') {
    expectArity(fields, 2, 'Signer::External');
    return {
      type: 'External',
      verifier: addressString(fields[0] as ScVal, 'verifier'),
      keyData: expectBytes(fields[1] as ScVal, 'key_data'),
    };
  }
  if (variant === 'Delegated') {
    expectArity(fields, 1, 'Signer::Delegated');
    return { type: 'Delegated', address: addressString(fields[0] as ScVal, 'delegated signer') };
  }
  throw new ManateeError('invalid-value', `unknown Signer variant ${variant}`);
}

export function contextRuleTypeFromScVal(v: ScVal): ContextRuleType {
  const { variant, fields } = expectEnum(v, 'ContextRuleType');
  const at = (i: number): ScVal => fields[i] as ScVal;
  switch (variant) {
    case 'Default':
      expectArity(fields, 0, variant);
      return { type: 'Default' };
    case 'CallContract':
      expectArity(fields, 1, variant);
      return { type: 'CallContract', contract: addressString(at(0), 'contract') };
    case 'CreateContract':
      expectArity(fields, 1, variant);
      return { type: 'CreateContract', wasmHash: expectBytes(at(0), 'wasm hash', 32) };
    case 'CreateContractExternalRef':
      expectArity(fields, 2, variant);
      return {
        type: 'CreateContractExternalRef',
        owner: addressString(at(0), 'owner'),
        tag: text(expectStringBytes(at(1), 'tag')),
      };
    default:
      throw new ManateeError('invalid-value', `unknown ContextRuleType variant ${variant}`);
  }
}

const RULE_FIELDS = [
  'context_type',
  'id',
  'name',
  'policies',
  'policy_ids',
  'signer_ids',
  'signers',
  'valid_until',
] as const;

export function contextRuleFromScVal(v: ScVal): ContextRule {
  const f = expectStruct(v, RULE_FIELDS, 'ContextRule');
  const signers = expectVec(f.signers, 'signers').map(signerFromScVal);
  const signerIds = expectVec(f.signer_ids, 'signer_ids').map((x) => expectU32(x, 'signer id'));
  const policies = expectVec(f.policies, 'policies').map((x) => addressString(x, 'policy'));
  const policyIds = expectVec(f.policy_ids, 'policy_ids').map((x) => expectU32(x, 'policy id'));
  if (signers.length !== signerIds.length)
    throw new ManateeError('invalid-value', 'signers and signer_ids differ in length');
  if (policies.length !== policyIds.length)
    throw new ManateeError('invalid-value', 'policies and policy_ids differ in length');
  return {
    id: expectU32(f.id, 'id'),
    contextType: contextRuleTypeFromScVal(f.context_type),
    name: text(expectStringBytes(f.name, 'name')),
    signers,
    signerIds,
    policies,
    policyIds,
    validUntil: expectOption(f.valid_until, 'valid_until', expectU32),
  };
}

export function rulePageFromScVal(v: ScVal): RulePage {
  const f = expectStruct(v, ['end_id', 'next_id', 'rules'] as const, 'RulePage');
  return {
    rules: expectVec(f.rules, 'rules').map(contextRuleFromScVal),
    nextId: expectU32(f.next_id, 'next_id'),
    endId: expectU32(f.end_id, 'end_id'),
  };
}

function policiesFromScVal(v: ScVal): PolicyInstall[] {
  const entries = expectType(v, 'map', 'policies').value;
  if (entries === null) throw new ManateeError('invalid-value', 'policies: absent map');
  // As the host keeps a map: keys strictly ascending, so none twice.
  for (let i = 1; i < entries.length; i++) {
    if (compareScVal((entries[i - 1] as { key: ScVal }).key, (entries[i] as { key: ScVal }).key) >= 0) {
      throw new ManateeError('invalid-value', 'policies: keys out of order or repeated');
    }
  }
  return entries.map(({ key, val }) => ({ policy: addressString(key, 'policy'), param: val }));
}

export function opFromScVal(v: ScVal): Op {
  const { variant, fields } = expectEnum(v, 'Op');
  const at = (i: number): ScVal => fields[i] as ScVal;
  const u32 = (i: number, what: string): number => expectU32(at(i), what);
  switch (variant) {
    case 'AddRule':
      expectArity(fields, 5, variant);
      return {
        op: variant,
        contextType: contextRuleTypeFromScVal(at(0)),
        name: text(expectStringBytes(at(1), 'name')),
        validUntil: expectOption(at(2), 'valid_until', expectU32),
        signers: expectVec(at(3), 'signers').map(signerFromScVal),
        policies: policiesFromScVal(at(4)),
      };
    case 'RemoveRule':
      expectArity(fields, 1, variant);
      return { op: variant, ruleId: u32(0, 'rule id') };
    case 'AddSigner':
      expectArity(fields, 2, variant);
      return { op: variant, ruleId: u32(0, 'rule id'), signer: signerFromScVal(at(1)) };
    case 'RemoveSigner':
      expectArity(fields, 2, variant);
      return { op: variant, ruleId: u32(0, 'rule id'), signerId: u32(1, 'signer id') };
    case 'AddPolicies':
      expectArity(fields, 2, variant);
      return { op: variant, ruleId: u32(0, 'rule id'), policies: policiesFromScVal(at(1)) };
    case 'RemovePolicy':
      expectArity(fields, 2, variant);
      return { op: variant, ruleId: u32(0, 'rule id'), policyId: u32(1, 'policy id') };
    case 'RenameRule':
      expectArity(fields, 2, variant);
      return { op: variant, ruleId: u32(0, 'rule id'), name: text(expectStringBytes(at(1), 'name')) };
    case 'SetValidUntil':
      expectArity(fields, 2, variant);
      return {
        op: variant,
        ruleId: u32(0, 'rule id'),
        validUntil: expectOption(at(1), 'valid_until', expectU32),
      };
    case 'Call':
      expectArity(fields, 3, variant);
      return {
        op: variant,
        contract: addressString(at(0), 'contract'),
        fn: expectSymbol(at(1), 'function'),
        args: expectVec(at(2), 'arguments'),
      };
    case 'Upgrade':
      expectArity(fields, 1, variant);
      return { op: variant, wasmHash: expectBytes(at(0), 'wasm hash', 32) };
    default:
      throw new ManateeError('invalid-value', `unknown Op variant ${variant}`);
  }
}

export function opsFromScVal(v: ScVal): Op[] {
  return expectVec(v, 'ops').map(opFromScVal);
}

// ------------------------------------------------------------------ batch results

/** What one operation of a batch returned (section 9, "Result"). */
export type OpResult =
  | { readonly op: 'AddRule'; readonly ruleId: number }
  | { readonly op: 'AddSigner'; readonly signerId: number }
  | { readonly op: 'AddPolicies'; readonly policyIds: readonly number[] }
  | { readonly op: 'Call'; readonly value: ScVal }
  | {
      readonly op:
        'RemoveRule' | 'RemoveSigner' | 'RemovePolicy' | 'RenameRule' | 'SetValidUntil' | 'Upgrade';
    };

/**
 * Pairs the `Vec<Val>` that `batch` returned with the operations sent, and
 * checks each result has the type its operation returns: one result per
 * operation; `u32` for `AddRule` and `AddSigner`; `Vec<u32>` with one id per
 * policy for `AddPolicies`; void for the rest, except `Call`, whose value is
 * passed through.
 */
export function batchResults(ops: readonly Op[], result: ScVal): OpResult[] {
  const values = expectVec(result, 'batch result');
  if (values.length !== ops.length) {
    throw new ManateeError(
      'invalid-value',
      `batch returned ${values.length} results for ${ops.length} operations`,
    );
  }
  return ops.map((op, i): OpResult => {
    const v = values[i] as ScVal;
    const what = `result ${i} (${op.op})`;
    switch (op.op) {
      case 'AddRule':
        return { op: op.op, ruleId: expectU32(v, what) };
      case 'AddSigner':
        return { op: op.op, signerId: expectU32(v, what) };
      case 'AddPolicies': {
        const policyIds = expectVec(v, what).map((x) => expectU32(x, what));
        if (policyIds.length !== op.policies.length) {
          throw new ManateeError(
            'invalid-value',
            `${what}: ${policyIds.length} ids for ${op.policies.length} policies`,
          );
        }
        return { op: op.op, policyIds };
      }
      case 'Call':
        return { op: op.op, value: v };
      default:
        expectType(v, 'void', what);
        return { op: op.op };
    }
  });
}
