/**
 * Account changes through `batch` (section 9), and the fee account's signers
 * that follow them.
 *
 * Each step is a stored-record transaction of its own. The order matters:
 * - add a passkey: its fee signer first, then the rule;
 * - remove a passkey: the rule first, then its fee signer (removing the first
 *   passkey sets the fee account's master weight to 0);
 * - replace the recovery code: the old code's backup signer off the fee
 *   account first (fee key only), then one batch (add, register, remove),
 *   then the new backup signer on, with any stale one put right;
 * - protection on and off: two batches each, the first undone by removing the
 *   rule it added.
 * `feeSignerHousekeeping` finds what is left to do after an interruption.
 */
import {
  type AccountView,
  type ContextRule,
  type WalletContracts,
  equalBytes,
  mlDsaPublicKeyHash,
  hardeningSigner,
  passkeySigner,
  type Signer,
  recoverySigner,
  type Op,
  type PasskeyPublicKeys,
  type RecoveryPublicKeys,
  addPasskeyOps,
  batchArgs,
  bytesToHex,
  decodeAccountAddress,
  hexToBytes,
  protectionOffStep1Ops,
  protectionOffStep2Ops,
  protectionOnStep1Ops,
  protectionOnStep2Ops,
  removeRuleOps,
  renameRuleOps,
  replaceRecoveryOps,
} from '@manatee/core';
import { MAX_ACCOUNT_SIGNERS, type SignerChange, prepareClassic, signerChangeOps } from '../classic.ts';
import { type ChainConfig, walletContracts } from '../config.ts';
import { type AccountAuthorization, type PreparedCall, prepareContractCall } from '../invoke.ts';
import { type ClassicAccount, RegistryKeyMismatchError, readClassicAccount, readRegisteredKey, readWalletAccount } from '../read.ts';
import type { FeePayer, TxRecord } from '../tx.ts';

export interface BatchParams {
  readonly feePayer: FeePayer;
  /** The account, the keeper rule (`ruleId`) and its signer. */
  readonly authorization: AccountAuthorization;
  readonly validForLedgers?: number;
}

/** `batch(ops, keeper)` on the account, signed through the keeper. */
export function prepareBatch(cfg: ChainConfig, params: BatchParams & { readonly ops: readonly Op[]; readonly label: string }): Promise<PreparedCall> {
  return prepareContractCall(cfg, {
    feePayer: params.feePayer,
    call: { contract: params.authorization.account, fn: 'batch', args: batchArgs(params.ops, params.authorization.ruleId) },
    authorization: params.authorization,
    ...(params.validForLedgers === undefined ? {} : { validForLedgers: params.validForLedgers }),
    label: params.label,
  });
}

/** The fee account would have more signers than the network allows (20 besides the master key). */
export class TooManySignersError extends Error {
  constructor() {
    super(`the fee account would have more than ${MAX_ACCOUNT_SIGNERS} signers`);
    this.name = 'TooManySignersError';
  }
}

/**
 * A change of the fee account's signers (the fee payer's account), as it
 * stands now: keys already there are not added again, keys not there not
 * removed, the fee account's own key goes by its master weight. Null when
 * there is nothing to change. Throws `TooManySignersError` past 20 signers.
 */
export async function prepareFeeSignerChange(
  cfg: ChainConfig,
  params: { readonly feePayer: FeePayer; readonly change: SignerChange; readonly label?: string },
): Promise<TxRecord | null> {
  const fee = await readClassicAccount(cfg, params.feePayer.address);
  if (fee.state !== 'live') throw new Error(`the fee account is ${fee.state}`);
  const a = fee.value;
  const master = bytesToHex(decodeAccountAddress(a.address));
  const present = new Set(a.signers.filter((x) => x.weight > 0).map((x) => bytesToHex(x.publicKey)));
  const add = (params.change.add ?? []).filter((k) => (bytesToHex(k) === master ? a.masterWeight === 0 : !present.has(bytesToHex(k))));
  const remove = (params.change.remove ?? []).filter((k) => (bytesToHex(k) === master ? a.masterWeight > 0 : present.has(bytesToHex(k))));
  const masterWeight = params.change.masterWeight === a.masterWeight ? undefined : params.change.masterWeight;
  const after = a.signers.length + a.otherSignerCount + add.filter((k) => bytesToHex(k) !== master).length - remove.filter((k) => bytesToHex(k) !== master).length;
  if (after > MAX_ACCOUNT_SIGNERS) throw new TooManySignersError();
  const ops = signerChangeOps({ add, remove, ...(masterWeight === undefined ? {} : { masterWeight }) }, a.address);
  if (ops.length === 0) return null;
  return prepareClassic(cfg, { feePayer: params.feePayer, operations: ops, label: params.label ?? 'fee-account-signers' });
}

/**
 * Step 2 of adding a passkey (after its fee signer): the rule. For an
 * ML-DSA passkey, its key's registration and its rule in one batch; check
 * its assertion with that key first (core's `verifyPasskeyAssertion`, or
 * `verifyAddRequest` for a request), and `checkPasskeyRule` after.
 * `hardeningPublicKey` is refused with an ML-DSA passkey.
 */
export function prepareAddPasskey(
  cfg: ChainConfig,
  params: BatchParams & { readonly name: string; readonly passkey: PasskeyPublicKeys; readonly hardeningPublicKey?: Uint8Array },
): Promise<PreparedCall> {
  return prepareBatch(cfg, {
    ...params,
    ops: addPasskeyOps({
      contracts: walletContracts(cfg),
      name: params.name,
      passkey: params.passkey,
      ...(params.hardeningPublicKey === undefined ? {} : { hardeningPublicKey: params.hardeningPublicKey }),
    }),
    label: 'add-passkey',
  });
}

/** Step 1 of removing a passkey (then its fee signer, see `feeSignerHousekeeping`). The keeper must be another rule. */
export function prepareRemoveRule(cfg: ChainConfig, params: BatchParams & { readonly ruleId: number }): Promise<PreparedCall> {
  return prepareBatch(cfg, { ...params, ops: removeRuleOps(params.ruleId), label: 'remove-rule' });
}

export function prepareRename(cfg: ChainConfig, params: BatchParams & { readonly ruleId: number; readonly name: string }): Promise<PreparedCall> {
  return prepareBatch(cfg, { ...params, ops: renameRuleOps(params.ruleId, params.name), label: 'rename' });
}

/**
 * Step 1 of replacing the recovery code: the old code's backup
 * signer comes off the fee account, signed by the fee key alone, so that from
 * here on the old code can never act on the fee account. Null when it is not
 * a signer (already removed). The rule still names it until the batch; a
 * device that puts the fee account right in between may add it again, and
 * the last step's `feeSignerHousekeeping` takes it off once the rule is gone.
 */
export async function prepareRemoveBackupSigner(
  cfg: ChainConfig,
  params: { readonly feePayer: FeePayer; readonly feeAccount: string; readonly backupSignerPublicKey: Uint8Array },
): Promise<TxRecord | null> {
  if (params.feePayer.address !== params.feeAccount) throw new Error('the fee payer must be the fee account itself');
  if (bytesToHex(params.feePayer.signerPublicKey) === bytesToHex(params.backupSignerPublicKey)) {
    throw new Error('the key that signs cannot remove its own key here');
  }
  const fee = await readClassicAccount(cfg, params.feeAccount);
  if (fee.state !== 'live') throw new Error(`the fee account is ${fee.state}`);
  const key = bytesToHex(params.backupSignerPublicKey);
  if (!fee.value.signers.some((s) => s.weight > 0 && bytesToHex(s.publicKey) === key)) return null;
  return prepareClassic(cfg, { feePayer: params.feePayer, operations: signerChangeOps({ remove: [params.backupSignerPublicKey] }), label: 'fee-account-old-backup' });
}

/** Step 2 of replacing the recovery code: add the new rule, register it, remove the old one, in one batch. */
export function prepareReplaceRecovery(
  cfg: ChainConfig,
  params: BatchParams & { readonly oldRuleId: number; readonly recovery: RecoveryPublicKeys; readonly lookupSecretKey: Uint8Array },
): Promise<PreparedCall> {
  return prepareBatch(cfg, {
    ...params,
    ops: replaceRecoveryOps({
      contracts: walletContracts(cfg),
      account: params.authorization.account,
      oldRuleId: params.oldRuleId,
      recovery: params.recovery,
      lookupSecretKey: params.lookupSecretKey,
    }),
    label: 'replace-recovery-code',
  });
}

/** Protection on, step 1 (keeper: the plain rule): add the two-signer rule. */
export function prepareProtectionOn(
  cfg: ChainConfig,
  params: BatchParams & { readonly name: string; readonly passkey: PasskeyPublicKeys; readonly hardeningPublicKey: Uint8Array },
): Promise<PreparedCall> {
  return prepareBatch(cfg, {
    ...params,
    ops: protectionOnStep1Ops({ contracts: walletContracts(cfg), name: params.name, passkey: params.passkey, hardeningPublicKey: params.hardeningPublicKey }),
    label: 'protection-on-1',
  });
}

/** Protection on, step 2 (keeper: the new two-signer rule): remove the plain rule. */
export function prepareProtectionOnFinish(cfg: ChainConfig, params: BatchParams & { readonly plainRuleId: number }): Promise<PreparedCall> {
  return prepareBatch(cfg, { ...params, ops: protectionOnStep2Ops(params.plainRuleId), label: 'protection-on-2' });
}

/** Protection off, step 1 (keeper: the two-signer rule): add the plain rule. */
export function prepareProtectionOff(
  cfg: ChainConfig,
  params: BatchParams & { readonly name: string; readonly passkey: PasskeyPublicKeys },
): Promise<PreparedCall> {
  return prepareBatch(cfg, {
    ...params,
    ops: protectionOffStep1Ops({ contracts: walletContracts(cfg), name: params.name, passkey: params.passkey }),
    label: 'protection-off-1',
  });
}

/** Protection off, step 2 (keeper: the new plain rule): remove the two-signer rule. */
export function prepareProtectionOffFinish(cfg: ChainConfig, params: BatchParams & { readonly hardenedRuleId: number }): Promise<PreparedCall> {
  return prepareBatch(cfg, { ...params, ops: protectionOffStep2Ops(params.hardenedRuleId), label: 'protection-off-2' });
}

/** Undoes step 1 of a protection switch (keeper: the rule that was there before): remove the rule it added. */
export function prepareUndoProtectionStep(cfg: ChainConfig, params: BatchParams & { readonly addedRuleId: number }): Promise<PreparedCall> {
  return prepareBatch(cfg, { ...params, ops: removeRuleOps(params.addedRuleId), label: 'protection-undo' });
}

export type PasskeyRuleCheck =
  | { readonly state: 'ok'; readonly ruleId: number }
  /** No rule has this passkey's signer (verifier and `key_data` exactly). */
  | { readonly state: 'missing' }
  /** The signer is there, but not in a plain passkey rule; or (ML-DSA) the registry does not hold its key (`registry`). */
  | { readonly state: 'different'; readonly ruleId: number; readonly reason: 'context' | 'expiry' | 'policies' | 'signers' | 'registry' };

/**
 * After adding a passkey: its rule is `Default`, without expiry or policy,
 * with exactly the signers the wallet computed (verifier and `key_data` byte
 * for byte): the passkey's alone, or with `hardeningPublicKey` the passkey's
 * then the hardening key's. On rules already read; the registry is not read.
 */
export function passkeyRuleCheck(rules: readonly ContextRule[], contracts: WalletContracts, passkey: PasskeyPublicKeys, hardeningPublicKey?: Uint8Array): PasskeyRuleCheck {
  const want = passkeySigner(contracts, passkey);
  if (want.type !== 'External') throw new Error('unreachable');
  const same = (x: Signer, y: Signer) => x.type === 'External' && y.type === 'External' && x.verifier === y.verifier && equalBytes(x.keyData, y.keyData);
  const wanted = hardeningPublicKey === undefined ? [want] : [want, hardeningSigner(contracts, hardeningPublicKey)];
  // With several rules for the passkey (a protection switch half done), the one of the expected shape.
  const candidates = rules.filter((r) => r.signers.some((x) => same(x, want)));
  const exact = candidates.find((r) => r.signers.length === wanted.length) ?? candidates[0];
  if (exact === undefined) return { state: 'missing' };
  const different = (reason: 'context' | 'expiry' | 'policies' | 'signers'): PasskeyRuleCheck => ({ state: 'different', ruleId: exact.id, reason });
  if (exact.contextType.type !== 'Default') return different('context');
  if (exact.validUntil !== null) return different('expiry');
  if (exact.policies.length > 0) return different('policies');
  if (exact.signers.length !== wanted.length || !wanted.every((w, i) => same(exact.signers[i] as Signer, w))) return different('signers');
  return { state: 'ok', ruleId: exact.id };
}

/**
 * `passkeyRuleCheck` on the account as it is now, and for an ML-DSA passkey
 * the registry entry read back: it must hold exactly this key.
 */
export async function checkPasskeyRule(
  cfg: ChainConfig,
  params: { readonly account: string; readonly passkey: PasskeyPublicKeys; readonly hardeningPublicKey?: Uint8Array },
): Promise<PasskeyRuleCheck> {
  const wallet = await readWalletAccount(cfg, params.account);
  if (wallet.state === 'missing') return { state: 'missing' };
  const check = passkeyRuleCheck(wallet.value.rules, walletContracts(cfg), params.passkey, params.hardeningPublicKey);
  const key = params.passkey.publicKey;
  if (check.state !== 'ok' || key.algorithm === 'P-256') return check;
  try {
    const entry = await readRegisteredKey(cfg, mlDsaPublicKeyHash(key.bytes));
    if (entry.state === 'missing' || !equalBytes(entry.value, key.bytes)) return { state: 'different', ruleId: check.ruleId, reason: 'registry' };
  } catch (e) {
    if (e instanceof RegistryKeyMismatchError) return { state: 'different', ruleId: check.ruleId, reason: 'registry' };
    throw e;
  }
  return check;
}

export type RecoveryRuleCheck =
  | { readonly state: 'ok'; readonly ruleId: number }
  /** No rule has this code's signer. */
  | { readonly state: 'missing' }
  /** A rule has the code's key, but not as computed (`key-data`), or the rule is not a plain recovery rule. */
  | { readonly state: 'different'; readonly ruleId: number | null; readonly reason: 'key-data' | 'context' | 'expiry' | 'policies' | 'signers' };

/**
 * After a creation or a replacement confirmed: the account's rule for this
 * recovery code, compared with what the wallet computed, without the code
 * signing anything (its public key stays here). The rule must be `Default`,
 * without expiry or policy, with exactly one signer: on the known ML-DSA
 * verifier, with `key_data` byte for byte
 * `sha256(pk) || 0x01 || 0x57 || 0x01 || backup fee signer || fee account`.
 */
export async function checkRecoveryRule(cfg: ChainConfig, params: { readonly account: string; readonly recovery: RecoveryPublicKeys }): Promise<RecoveryRuleCheck> {
  const wallet = await readWalletAccount(cfg, params.account);
  if (wallet.state === 'missing') return { state: 'missing' };
  return recoveryRuleCheck(wallet.value.rules, walletContracts(cfg), params.recovery);
}

/** `checkRecoveryRule` on rules already read. */
export function recoveryRuleCheck(rules: readonly ContextRule[], contracts: WalletContracts, recovery: RecoveryPublicKeys): RecoveryRuleCheck {
  const want = recoverySigner(contracts, recovery);
  if (want.type !== 'External') throw new Error('unreachable');
  const hash = mlDsaPublicKeyHash(recovery.publicKey);
  const exact = rules.find((r) => r.signers.some((x) => x.type === 'External' && x.verifier === want.verifier && equalBytes(x.keyData, want.keyData)));
  if (exact === undefined) {
    const near = rules.find((r) => r.signers.some((x) => x.type === 'External' && x.keyData.length >= 32 && equalBytes(x.keyData.subarray(0, 32), hash)));
    return near === undefined ? { state: 'missing' } : { state: 'different', ruleId: near.id, reason: 'key-data' };
  }
  const different = (reason: 'context' | 'expiry' | 'policies' | 'signers'): RecoveryRuleCheck => ({ state: 'different', ruleId: exact.id, reason });
  if (exact.contextType.type !== 'Default') return different('context');
  if (exact.validUntil !== null) return different('expiry');
  if (exact.policies.length > 0) return different('policies');
  if (exact.signers.length !== 1) return different('signers');
  return { state: 'ok', ruleId: exact.id };
}

/**
 * What the fee account's signers should be, from the account's rules: every
 * passkey's fee key and every recovery rule's backup signer; the master key
 * (the first passkey's fee key) only while that passkey is in a rule.
 *
 * Returns the changes that get there, each a transaction of its own, in
 * order:
 * 1. removals: a key that is no longer in a rule loses its hold first, even
 *    when the fee account cannot afford the reserve of what is to be added;
 * 2. additions, as many as fit in 20 signers;
 * 3. the removal of `signer`, the key that signs these transactions, last.
 * While the account has custom rules (a threshold of recovery codes, say),
 * a signer the rules do not explain may belong to one of them: nothing is
 * removed then, only added.
 */
export function feeSignerSteps(view: AccountView, feeAccount: ClassicAccount, signer?: Uint8Array): SignerChange[] {
  const master = bytesToHex(decodeAccountAddress(feeAccount.address));
  const self = signer === undefined ? null : bytesToHex(signer);
  const expected = new Set<string>();
  for (const p of view.passkeys) expected.add(bytesToHex(p.passkey.feePublicKey));
  for (const r of view.recoveryRules) expected.add(bytesToHex(r.backupFeeSignerPublicKey));
  if (expected.size === 0) return []; // never leave the fee account without a signer
  const mayRemove = view.customRules.length === 0;

  const present = feeAccount.signers.filter((s) => s.weight > 0).map((s) => bytesToHex(s.publicKey));
  const masterOn = feeAccount.masterWeight > 0;
  const stale = mayRemove ? present.filter((k) => !expected.has(k)) : [];
  const masterStale = mayRemove && masterOn && !expected.has(master);
  const toBytes = (hex: string) => hexToBytes(hex);
  const steps: SignerChange[] = [];

  const first = stale.filter((k) => k !== self);
  const masterFirst = masterStale && master !== self;
  const removeFirst: SignerChange | null =
    first.length > 0 || masterFirst ? { remove: first.map(toBytes), add: [], ...(masterFirst ? { masterWeight: 0 } : {}) } : null;

  const room = MAX_ACCOUNT_SIGNERS - feeAccount.otherSignerCount - (present.length - first.length);
  const missing = [...expected].filter((k) => k !== master && !present.includes(k));
  const add = missing.slice(0, Math.max(0, room));
  const masterBack = expected.has(master) && !masterOn;
  const additions: SignerChange | null =
    add.length > 0 || masterBack ? { remove: [], add: add.map(toBytes), ...(masterBack ? { masterWeight: 1 } : {}) } : null;

  // Removing first must leave a key that can sign what follows; otherwise add first.
  const keeps =
    present.some((k) => expected.has(k) || k === self) || (masterOn && (expected.has(master) || master === self) && !masterFirst);
  if (keeps) steps.push(...[removeFirst, additions].filter((c): c is SignerChange => c !== null));
  else {
    // Adding first happens while every stale key is still there: only as many as fit beside them. With no room
    // at all, all stale keys but one go first, the additions follow, the last stale key after them.
    const roomNow = MAX_ACCOUNT_SIGNERS - feeAccount.otherSignerCount - present.length;
    if (roomNow > 0 || first.length <= 1) {
      const fit = missing.slice(0, Math.max(0, roomNow));
      const addNow: SignerChange | null =
        fit.length > 0 || masterBack ? { remove: [], add: fit.map(toBytes), ...(masterBack ? { masterWeight: 1 } : {}) } : null;
      steps.push(...[addNow, removeFirst].filter((c): c is SignerChange => c !== null));
    } else {
      const kept = first[first.length - 1] as string;
      steps.push({ remove: first.slice(0, -1).map(toBytes), add: [] });
      const fit = missing.slice(0, Math.max(0, MAX_ACCOUNT_SIGNERS - feeAccount.otherSignerCount - (present.length - first.length + 1)));
      if (fit.length > 0 || masterBack) steps.push({ remove: [], add: fit.map(toBytes), ...(masterBack ? { masterWeight: 1 } : {}) });
      steps.push({ remove: [toBytes(kept)], add: [], ...(masterFirst ? { masterWeight: 0 } : {}) });
    }
  }

  const lastKey = stale.filter((k) => k === self);
  const masterLast = masterStale && master === self;
  if (lastKey.length > 0 || masterLast) steps.push({ remove: lastKey.map(toBytes), add: [], ...(masterLast ? { masterWeight: 0 } : {}) });
  return steps;
}

/**
 * The next change of `feeSignerSteps`, or null when the signers are right.
 * Apply it, then ask again: one change per transaction.
 */
export function feeSignerHousekeeping(view: AccountView, feeAccount: ClassicAccount, signer?: Uint8Array): SignerChange | null {
  return feeSignerSteps(view, feeAccount, signer)[0] ?? null;
}
