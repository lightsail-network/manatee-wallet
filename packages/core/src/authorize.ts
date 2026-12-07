/**
 * Section 10: the account's signature in a Soroban authorisation entry.
 *
 *   AuthDigestPreimage = {account, context_rule_ids, signature_payload}
 *   digest             = SHA-256(XDR(AuthDigestPreimage))
 *   AuthPayload        = {context_rule_ids, signers: Map<Signer, Bytes>}
 *
 * Signing is two steps, because a passkey signs asynchronously:
 * `prepareAuthEntry` gives the digest every signer signs, `completeAuthEntry`
 * puts their `sig_data` into the entry.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { type Signer, signerToScVal } from './account.ts';
import { equalBytes } from './bytes.ts';
import { ManateeError, assertLength } from './errors.ts';
import { decodeContractAddress } from './strkey.ts';
import {
  type AuthEntry,
  type AuthorizedInvocation,
  countInvocations,
  decodeAuthEntry,
  encodeInvocation,
  entrySignaturePayload,
} from './xdr/auth-entry.ts';
import { base64Decode } from './xdr/codec.ts';
import {
  type ScVal,
  encodeScVal,
  scvAddress,
  scvBytes,
  scvMap,
  scvStruct,
  scvU32,
  scvVec,
  scvVoid,
} from './xdr/scval.ts';
import { networkId } from './xdr.ts';

export interface SignerSignature {
  readonly signer: Signer;
  /** The verifier's `sig_data` for this signer. */
  readonly sigData: Uint8Array;
}

/** `AuthDigestPreimage` as a contract value. */
export function authDigestPreimage(params: {
  readonly account: string;
  readonly contextRuleIds: readonly number[];
  readonly signaturePayload: Uint8Array;
}): ScVal {
  assertLength(params.signaturePayload, 32, 'signature payload');
  return scvStruct({
    account: scvAddress(params.account),
    context_rule_ids: scvVec(params.contextRuleIds.map(scvU32)),
    signature_payload: scvBytes(params.signaturePayload),
  });
}

/** The 32 bytes every signer signs: `SHA-256(XDR(AuthDigestPreimage))`. */
export function authDigest(params: Parameters<typeof authDigestPreimage>[0]): Uint8Array {
  return sha256(encodeScVal(authDigestPreimage(params)));
}

/** `AuthPayload`: the rule ids and each signer's `sig_data`, the map sorted by signer. */
export function authPayload(
  contextRuleIds: readonly number[],
  signatures: readonly SignerSignature[],
): ScVal {
  return scvStruct({
    context_rule_ids: scvVec(contextRuleIds.map(scvU32)),
    signers: scvMap(signatures.map((s) => ({ key: signerToScVal(s.signer), val: scvBytes(s.sigData) }))),
  });
}

/** One rule id per invocation of the tree, all the same rule. */
export function sameRuleForEveryInvocation(root: AuthorizedInvocation, ruleId: number): number[] {
  return new Array<number>(countInvocations(root)).fill(ruleId);
}

export interface PreparedAuthEntry {
  /** The entry with `signature_expiration_ledger` set and the signature still void. */
  readonly entry: AuthEntry;
  readonly account: string;
  readonly contextRuleIds: readonly number[];
  readonly signaturePayload: Uint8Array;
  /** What every signer signs (the WebAuthn challenge, the ML-DSA message). */
  readonly digest: Uint8Array;
}

/**
 * Sets the expiration ledger of an unsigned entry (for example one returned
 * by simulation) and computes its digest. The entry must have address
 * credentials for `account`, and its root invocation must be exactly
 * `expectedInvocation` (contract, function, arguments and sub-invocations,
 * compared as XDR): an RPC's entry is never signed for a call the caller did
 * not ask for. `contextRuleIds` needs one id per invocation.
 */
export function prepareAuthEntry(
  entry: AuthEntry | Uint8Array | string,
  options: {
    readonly networkPassphrase: string;
    readonly account: string;
    readonly signatureExpirationLedger: number;
    readonly contextRuleIds: readonly number[];
    /** The call the caller means, with exactly the sub-invocations it allows. */
    readonly expectedInvocation: AuthorizedInvocation;
  },
): PreparedAuthEntry {
  const parsed =
    typeof entry === 'string'
      ? decodeAuthEntry(base64Decode(entry))
      : entry instanceof Uint8Array
        ? decodeAuthEntry(entry)
        : entry;
  const c = parsed.credentials;
  if (c.type === 'sourceAccount')
    throw new ManateeError('invalid-value', 'the entry does not have address credentials');
  const accountId = decodeContractAddress(options.account);
  if (c.address.type !== 'contract' || !equalBytes(c.address.contractId, accountId)) {
    throw new ManateeError('invalid-value', 'the entry is for another address');
  }
  if (!equalBytes(encodeInvocation(parsed.rootInvocation), encodeInvocation(options.expectedInvocation))) {
    throw new ManateeError('invalid-value', 'the entry authorises another call than the one expected');
  }
  const count = countInvocations(parsed.rootInvocation);
  if (options.contextRuleIds.length !== count) {
    throw new ManateeError(
      'invalid-value',
      `the entry has ${count} invocations but ${options.contextRuleIds.length} rule ids were given`,
    );
  }
  const prepared: AuthEntry = {
    credentials: { ...c, signatureExpirationLedger: options.signatureExpirationLedger, signature: scvVoid },
    rootInvocation: parsed.rootInvocation,
  };
  // The entry keeps its credential type; the payload depends on it (section 10).
  const payload = entrySignaturePayload(networkId(options.networkPassphrase), prepared);
  return {
    entry: prepared,
    account: options.account,
    contextRuleIds: [...options.contextRuleIds],
    signaturePayload: payload,
    digest: authDigest({
      account: options.account,
      contextRuleIds: options.contextRuleIds,
      signaturePayload: payload,
    }),
  };
}

/** The entry with the account's `AuthPayload` as its signature. */
export function completeAuthEntry(
  prepared: PreparedAuthEntry,
  signatures: readonly SignerSignature[],
): AuthEntry {
  if (signatures.length === 0) throw new ManateeError('invalid-value', 'no signatures');
  const c = prepared.entry.credentials;
  if (c.type === 'sourceAccount')
    throw new ManateeError('invalid-value', 'the entry does not have address credentials');
  return {
    credentials: { ...c, signature: authPayload(prepared.contextRuleIds, signatures) },
    rootInvocation: prepared.entry.rootInvocation,
  };
}
