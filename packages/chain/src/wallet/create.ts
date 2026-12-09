/**
 * Creating a wallet.
 *
 * 1. `planWalletCreation`, before any money arrives: the address, the signed
 *    creation request, and the passkey's pre-signed check (an empty batch
 *    signed through rule 0, valid for 30 days). The plan holds no secret;
 *    store it. The recovery code signs nothing: its keys are checked
 *    locally (`selfCheckRecoveryCode` in core) while the words are in
 *    memory, so that its ML-DSA public key reaches nobody before it signs a
 *    real transaction.
 * 2. Once the fee account holds 5 XLM: `prepareDeployment`, store, submit.
 *    Whatever the outcome, `verifyCreation` looks at the chain: the account
 *    existing with the expected rules is success (someone else may have
 *    submitted the same request).
 * 3. `verifyCreation` compares every rule with the plan, the recovery
 *    signer's whole `key_data` included; `runPresignedChecks`: the passkey
 *    can sign, without a new confirmation.
 * 4. `prepareAddBackupSigner`, then `prepareMoveExcess` (money.ts).
 */
import {
  type AuthEntry,
  type ContextRule,
  type Op,
  type PasskeyPublicKeys,
  base64Decode,
  base64Encode,
  batchArgs,
  bytesToHex,
  createWalletOps,
  equalBytes,
  mlDsaPublicKeyHash,
  decodeAuthEntry,
  decodeScVal,
  encodeAccountAddress,
  encodeAuthEntry,
  encodeScVal,
  hexToBytes,
  opsFromScVal,
  opsToScVal,
  scAddressFromStrKey,
  scAddressToStrKey,
  scvVoid,
  secureRandomBytes,
  signerToScVal,
  walletAddress,
  walletDeployment,
  ed25519KeyPairFromSeed,
  wipe,
} from '@manatee/core';
import { signerChangeOps, prepareClassic } from '../classic.ts';
import { type ChainConfig, feeLimits, walletContracts } from '../config.ts';
import { type AccountSigner, type PreparedCall, prepareContractCall, signEntries, simulateSignedCall } from '../invoke.ts';
import {
  ContractCallError,
  RegistryKeyMismatchError,
  lookupRecoveryIndex,
  readClassicAccount,
  readContract,
  readRegisteredKey,
  readWalletAccount,
} from '../read.ts';
import type { FeePayer, TxRecord } from '../tx.ts';
import { FEE_RULES } from './money.ts';

/** About 30 days of 5-second ledgers. */
export const PRESIGNED_CHECK_LEDGERS = 30 * 17_280;

export interface PresignedCheck {
  readonly ruleId: number;
  /** Base64 signed `SorobanAuthorizationEntry` for `batch([], ruleId)`. */
  readonly entry: string;
}

export interface CreationPlan {
  readonly version: 1;
  readonly networkPassphrase: string;
  /** The wallet's address. Not shown to the user until `verifyCreation` says created. */
  readonly account: string;
  /** The fee account: the first passkey's fee key. */
  readonly feeAccount: string;
  readonly backupSignerPublicKey: string;
  readonly lookupPublicKey: string;
  readonly wasmHash: string;
  /** Base64 XDR of the constructor's `Vec<Op>`. */
  readonly ops: string;
  /** Base64 XDR of each `deploy` argument. */
  readonly deployArgs: readonly string[];
  /** `recovery` only in plans made before the recovery code stopped signing a check; it is no longer simulated. */
  readonly checks: { readonly passkey: PresignedCheck; readonly recovery?: PresignedCheck };
  /** The ledger the pre-signed checks expire at. */
  readonly checksExpireAt: number;
}

export interface CreationKeys {
  /** The one-time deploy key's seed. Wiped by nobody here; the caller discards it. */
  readonly ephemeralSecretKey: Uint8Array;
  /** The first passkey: public key, fee key (for this address) and credential id. */
  readonly passkey: PasskeyPublicKeys;
  /**
   * A P-256 passkey's hardening key (from its PRF output): rule 0 is then the
   * two-signer rule, post-quantum from the start, and the passkey's check
   * carries both signatures. Refused with an ML-DSA passkey.
   */
  readonly hardeningPublicKey?: Uint8Array;
  readonly recovery: {
    readonly publicKey: Uint8Array;
    readonly backupFeeSignerPublicKey: Uint8Array;
    readonly lookupSecretKey: Uint8Array;
    readonly lookupPublicKey: Uint8Array;
  };
  /**
   * Signs the passkey's check (one passkey confirmation, before the recovery code exists), or
   * the check already signed with `presignCheck` at that step. A signed check
   * sets the expiry of the recovery code's check too.
   */
  readonly signPasskeyCheck: AccountSigner | PresignedCheck;
  /** No longer used: the recovery code signs no check (its keys are checked locally). Ignored when given. */
  readonly signRecoveryCheck?: AccountSigner;
}

/** The wallet's address for a one-time deploy key: known before anything exists (fee keys need it). */
export function creationAddress(cfg: ChainConfig, ephemeralSecretKey: Uint8Array): string {
  const kp = ed25519KeyPairFromSeed(ephemeralSecretKey);
  try {
    return walletAddress(cfg.networkPassphrase, cfg.contracts.deployer, kp.publicKey);
  } finally {
    wipe(kp.secretKey);
  }
}

/** An unsigned entry authorising `batch([], keeper)` on `account`, with a random nonce. */
export function emptyBatchEntry(account: string, keeper: number, expiration: number): AuthEntry {
  const nonce = new DataView(secureRandomBytes(8).buffer).getBigInt64(0);
  return {
    credentials: { type: 'address', address: scAddressFromStrKey(account), nonce, signatureExpirationLedger: expiration, signature: scvVoid },
    rootInvocation: {
      function: { type: 'contractFn', contract: scAddressFromStrKey(account), functionName: 'batch', args: batchArgs([], keeper) },
      subInvocations: [],
    },
  };
}

/**
 * Signs `batch([], ruleId)` on `account`, which need not exist yet: a check
 * that is only ever simulated.
 */
export async function presignCheck(
  cfg: ChainConfig,
  params: { readonly account: string; readonly ruleId: number; readonly expiresAt: number; readonly sign: AccountSigner },
): Promise<PresignedCheck> {
  const [entry] = await signEntries(
    cfg,
    [emptyBatchEntry(params.account, params.ruleId, params.expiresAt)],
    params.expiresAt,
    { account: params.account, ruleId: params.ruleId, sign: params.sign },
    { call: { contract: params.account, fn: 'batch', args: batchArgs([], params.ruleId) } },
  );
  return { ruleId: params.ruleId, entry: base64Encode(encodeAuthEntry(entry as AuthEntry)) };
}

/** The expiry ledger of a signed check, after checking it is the account's check through `ruleId`. */
function presignedExpiry(check: PresignedCheck, account: string, ruleId: number): number {
  const c = decodeAuthEntry(base64Decode(check.entry)).credentials;
  if (check.ruleId !== ruleId || c.type === 'sourceAccount' || scAddressToStrKey(c.address) !== account) {
    throw new Error(`the signed check is not ${account}'s check through rule ${ruleId}`);
  }
  return c.signatureExpirationLedger;
}

/** Everything computed before any money arrives. */
export async function planWalletCreation(
  cfg: ChainConfig,
  keys: CreationKeys,
  options: { readonly checkValidForLedgers?: number } = {},
): Promise<CreationPlan> {
  const contracts = walletContracts(cfg);
  const account = creationAddress(cfg, keys.ephemeralSecretKey);
  const ops = createWalletOps({
    contracts,
    account,
    passkey: keys.passkey,
    recovery: {
      publicKey: keys.recovery.publicKey,
      backupFeeSignerPublicKey: keys.recovery.backupFeeSignerPublicKey,
      feeAccountPublicKey: keys.passkey.feePublicKey,
    },
    lookupSecretKey: keys.recovery.lookupSecretKey,
    ...(keys.hardeningPublicKey === undefined ? {} : { hardeningPublicKey: keys.hardeningPublicKey }),
  });
  const deployment = walletDeployment({
    networkPassphrase: cfg.networkPassphrase,
    deployer: cfg.contracts.deployer,
    wasmHash: cfg.accountWasmHash,
    ephemeralSecretKey: keys.ephemeralSecretKey,
    ops,
  });

  const given = typeof keys.signPasskeyCheck === 'function' ? null : keys.signPasskeyCheck;
  const expiration =
    given !== null
      ? presignedExpiry(given, account, 0)
      : (await cfg.rpc.getLatestLedger()).sequence + (options.checkValidForLedgers ?? PRESIGNED_CHECK_LEDGERS);
  const sign = (ruleId: number, signer: AccountSigner) => presignCheck(cfg, { account, ruleId, expiresAt: expiration, sign: signer });

  return {
    version: 1,
    networkPassphrase: cfg.networkPassphrase,
    account,
    feeAccount: encodeAccountAddress(keys.passkey.feePublicKey),
    backupSignerPublicKey: bytesToHex(keys.recovery.backupFeeSignerPublicKey),
    lookupPublicKey: bytesToHex(keys.recovery.lookupPublicKey),
    wasmHash: bytesToHex(cfg.accountWasmHash),
    ops: base64Encode(encodeScVal(opsToScVal(ops))),
    deployArgs: deployment.deployArgs.map((a) => base64Encode(encodeScVal(a))),
    checks: { passkey: given ?? (await sign(0, keys.signPasskeyCheck as AccountSigner)) },
    checksExpireAt: expiration,
  };
}

export type FundingState =
  | { readonly state: 'missing' }
  | { readonly state: 'short'; readonly balance: bigint; readonly needed: bigint }
  | { readonly state: 'funded'; readonly balance: bigint };

/** Whether the fee account has received the 5 XLM creation needs. */
export async function creationFunding(cfg: ChainConfig, plan: CreationPlan): Promise<FundingState> {
  const a = await readClassicAccount(cfg, plan.feeAccount);
  if (a.state !== 'live') return { state: 'missing' };
  if (a.value.balance < FEE_RULES.activationMinimum) {
    return { state: 'short', balance: a.value.balance, needed: FEE_RULES.activationMinimum - a.value.balance };
  }
  return { state: 'funded', balance: a.value.balance };
}

/** The `deploy` transaction. Store the record, then submit it; then call `verifyCreation` whatever happened. */
export function prepareDeployment(cfg: ChainConfig, plan: CreationPlan, feePayer: FeePayer): Promise<PreparedCall> {
  return prepareContractCall(cfg, {
    feePayer,
    call: { contract: cfg.contracts.deployer, fn: 'deploy', args: plan.deployArgs.map((a) => decodeScVal(base64Decode(a))) },
    label: 'create-wallet',
    maxFee: feeLimits(cfg).creation,
  });
}

export type CreationState =
  | { readonly state: 'missing' }
  /** A contract is there but not the one the plan creates (other code or other rules). */
  | { readonly state: 'different'; readonly reason: string }
  | { readonly state: 'created'; readonly rules: readonly ContextRule[] };

const opRules = (ops: readonly Op[]) =>
  ops.flatMap((op) => (op.op === 'AddRule' ? [op] : []));

/** The keys a plan's constructor registers in the key registry (an ML-DSA passkey's). */
function registeredKeys(cfg: ChainConfig, plan: CreationPlan): Uint8Array[] {
  return opsFromScVal(decodeScVal(base64Decode(plan.ops))).flatMap((op) => {
    if (op.op !== 'Call' || op.fn !== 'register' || op.contract !== cfg.contracts.keyRegistry) return [];
    const arg = op.args[0];
    return arg?.type === 'bytes' ? [arg.value] : [];
  });
}

/**
 * Compares the account on the chain with the plan: the code hash, every
 * rule the constructor adds, the recovery index entry and, for an ML-DSA
 * passkey, its key in the registry (`reason` `registry`). An archived account
 * is compared all the same.
 */
export async function verifyCreation(cfg: ChainConfig, plan: CreationPlan): Promise<CreationState> {
  // The code first: a contract of other code is never run, not even in simulation.
  const contract = await readContract(cfg, plan.account);
  if (contract.state === 'missing') return { state: 'missing' };
  if (contract.value.wasmHash === null || bytesToHex(contract.value.wasmHash) !== plan.wasmHash) {
    return { state: 'different', reason: 'code' };
  }
  const account = await readWalletAccount(cfg, plan.account);
  if (account.state === 'missing') return { state: 'missing' };
  const { rules } = account.value;
  const expected = opRules(opsFromScVal(decodeScVal(base64Decode(plan.ops))));
  if (rules.length !== expected.length) return { state: 'different', reason: 'rule count' };
  for (let i = 0; i < expected.length; i++) {
    const e = expected[i] as Extract<Op, { op: 'AddRule' }>;
    const r = rules[i] as ContextRule;
    const sameSigners =
      r.signers.length === e.signers.length &&
      r.signers.every((s, j) => bytesToHex(encodeScVal(signerToScVal(s))) === bytesToHex(encodeScVal(signerToScVal(e.signers[j]!))));
    const same =
      r.id === i &&
      r.name === e.name &&
      r.contextType.type === e.contextType.type &&
      r.validUntil === e.validUntil &&
      r.policies.length === e.policies.length &&
      sameSigners;
    if (!same) return { state: 'different', reason: `rule ${i}` };
  }
  // The constructor registered the recovery code in the index.
  if ((await lookupRecoveryIndex(cfg, hexToBytes(plan.lookupPublicKey))) !== plan.account) return { state: 'different', reason: 'index' };
  // And an ML-DSA passkey's key in the key registry: read back, byte for byte.
  for (const key of registeredKeys(cfg, plan)) {
    try {
      const entry = await readRegisteredKey(cfg, mlDsaPublicKeyHash(key));
      if (entry.state === 'missing' || !equalBytes(entry.value, key)) return { state: 'different', reason: 'registry' };
    } catch (e) {
      if (e instanceof RegistryKeyMismatchError) return { state: 'different', reason: 'registry' };
      throw e;
    }
  }
  return { state: 'created', rules };
}

export type CheckResult =
  /** `notSimulated`: the recovery code's, now checked locally and by `verifyCreation` instead. */
  | { readonly ok: true; readonly notSimulated?: true }
  | { readonly ok: false; readonly expired: boolean; readonly error: string; readonly events: readonly string[] };

/**
 * Simulates the passkey's pre-signed check (no submission, no
 * confirmation). `expired` means the check is past its ledger: ask for a
 * fresh signature. The recovery code's check, in a plan that still has one,
 * is not simulated (it would send the code's public key): `recovery` is
 * `{ ok: true, notSimulated: true }`.
 */
export async function runPresignedChecks(
  cfg: ChainConfig,
  plan: CreationPlan,
): Promise<{ readonly passkey: CheckResult; readonly recovery: CheckResult }> {
  const latest = await cfg.rpc.getLatestLedger();
  const run = async (check: PresignedCheck): Promise<CheckResult> => {
    if (latest.sequence > plan.checksExpireAt) return { ok: false, expired: true, error: 'expired', events: [] };
    try {
      await simulateSignedCall(cfg, {
        source: plan.feeAccount,
        call: { contract: plan.account, fn: 'batch', args: batchArgs([], check.ruleId) },
        entries: [decodeAuthEntry(base64Decode(check.entry))],
      });
      return { ok: true };
    } catch (e) {
      if (e instanceof ContractCallError) return { ok: false, expired: false, error: e.message, events: e.events };
      throw e;
    }
  };
  return { passkey: await run(plan.checks.passkey), recovery: { ok: true, notSimulated: true } };
}

/** Adds the recovery code's backup signer to the fee account. Null if it is already there. */
export async function prepareAddBackupSigner(cfg: ChainConfig, plan: CreationPlan, feePayer: FeePayer): Promise<TxRecord | null> {
  const fee = await readClassicAccount(cfg, plan.feeAccount);
  const backup = hexToBytes(plan.backupSignerPublicKey);
  if (fee.state === 'live' && fee.value.signers.some((s) => bytesToHex(s.publicKey) === plan.backupSignerPublicKey && s.weight > 0)) {
    return null;
  }
  return prepareClassic(cfg, { feePayer, operations: signerChangeOps({ add: [backup] }), label: 'fee-account-backup-signer' });
}

/** The ops of a plan, decoded. */
export function planOps(plan: CreationPlan): Op[] {
  return opsFromScVal(decodeScVal(base64Decode(plan.ops)));
}
