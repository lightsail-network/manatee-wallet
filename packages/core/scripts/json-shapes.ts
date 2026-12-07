/**
 * The plain JSON shapes of rules and operations used in spec/vectors
 * (`account-reads.json`, `contracts.json`).
 */
import {
  type ContextRule,
  type ContextRuleType,
  type Op,
  type Signer,
  bytesToHex,
  encodeScVal,
} from '../src/index.ts';

export type ContextTypeJson =
  | 'Default'
  | { CallContract: string }
  | { CreateContract: string }
  | { CreateContractExternalRef: [string, string] };

export type SignerJson = { verifier: string; key_data_hex: string } | { delegated: string };

export interface RuleJson {
  id: number;
  name: string;
  context_type: ContextTypeJson;
  valid_until: number | null;
  signers: SignerJson[];
  policies: string[];
  signer_ids: number[];
  policy_ids: number[];
  kind?: string;
}

export function contextTypeToJson(t: ContextRuleType): ContextTypeJson {
  switch (t.type) {
    case 'Default':
      return 'Default';
    case 'CallContract':
      return { CallContract: t.contract };
    case 'CreateContract':
      return { CreateContract: bytesToHex(t.wasmHash) };
    case 'CreateContractExternalRef':
      return { CreateContractExternalRef: [t.owner, t.tag] };
  }
}

export function signerToJson(s: Signer): SignerJson {
  return s.type === 'External'
    ? { verifier: s.verifier, key_data_hex: bytesToHex(s.keyData) }
    : { delegated: s.address };
}

export function ruleToJson(rule: ContextRule, kind?: string): RuleJson {
  return {
    id: rule.id,
    name: rule.name,
    context_type: contextTypeToJson(rule.contextType),
    valid_until: rule.validUntil,
    signers: rule.signers.map(signerToJson),
    policies: [...rule.policies],
    signer_ids: [...rule.signerIds],
    policy_ids: [...rule.policyIds],
    ...(kind === undefined ? {} : { kind }),
  };
}

export function opToJson(op: Op): Record<string, unknown> {
  switch (op.op) {
    case 'AddRule':
      return {
        op: op.op,
        context_type: contextTypeToJson(op.contextType),
        name: op.name,
        valid_until: op.validUntil,
        signers: op.signers.map(signerToJson),
        policies: op.policies.map((p) => ({
          policy: p.policy,
          param_xdr_hex: bytesToHex(encodeScVal(p.param)),
        })),
      };
    case 'RemoveRule':
      return { op: op.op, rule_id: op.ruleId };
    case 'AddSigner':
      return { op: op.op, rule_id: op.ruleId, signer: signerToJson(op.signer) };
    case 'RemoveSigner':
      return { op: op.op, rule_id: op.ruleId, signer_id: op.signerId };
    case 'AddPolicies':
      return {
        op: op.op,
        rule_id: op.ruleId,
        policies: op.policies.map((p) => ({
          policy: p.policy,
          param_xdr_hex: bytesToHex(encodeScVal(p.param)),
        })),
      };
    case 'RemovePolicy':
      return { op: op.op, rule_id: op.ruleId, policy_id: op.policyId };
    case 'RenameRule':
      return { op: op.op, rule_id: op.ruleId, name: op.name };
    case 'SetValidUntil':
      return { op: op.op, rule_id: op.ruleId, valid_until: op.validUntil };
    case 'Call':
      return {
        op: op.op,
        contract: op.contract,
        function: op.fn,
        args_xdr_hex: op.args.map((a) => bytesToHex(encodeScVal(a))),
      };
    case 'Upgrade':
      return { op: op.op, wasm_hash_hex: bytesToHex(op.wasmHash) };
  }
}
