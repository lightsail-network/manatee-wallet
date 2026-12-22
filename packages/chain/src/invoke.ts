/**
 * Contract calls authorised by a smart account, paid for by a fee account.
 *
 *   build → simulate (records what must be authorised) → each of the
 *   account's entries to the caller's signer → simulate again (only this run
 *   includes the verifiers and the real cost) → assemble with that run's
 *   resources and fee, the signed entries untouched → the fee payer signs.
 *
 * The result is a `TxRecord` to store before submitting.
 *
 * Archived entries (observed on protocol 30): simulation lists them in the
 * transaction data (`archivedSorobanEntries`), and a transaction built from
 * that data restores them itself, paid by the fee payer as part of the
 * resource fee. `PreparedCall.restore` says how many and roughly what that
 * part costs. Contract code is never restored here (`SharedCodeArchivedError`):
 * all wallets share it, and its rent is not one wallet's to pay. A
 * simulation that returns a `restorePreamble` instead (older RPCs) is refused
 * with `ArchivedEntriesError`; nothing is restored behind the caller's back.
 *
 * What the RPC answers is checked before anything is signed: the
 * authorisation entries against the call (`checkAuthorizationEntries`), the
 * total fee against its limit (`FeeTooHighError`, see fees.ts).
 */
import {
  type AuthEntry,
  type AuthorizedInvocation,
  type Op,
  type PreparedAuthEntry,
  type ScVal,
  type SignerSignature,
  batchArgs,
  completeAuthEntry,
  decodeAuthEntry,
  encodeAuthEntry,
  encodeInvocation,
  equalBytes,
  prepareAuthEntry,
  scAddressFromStrKey,
  sameRuleForEveryInvocation,
  scAddressToStrKey,
  base64Decode,
  base64Encode,
  secureRandomBytes,
} from '@manatee/core';
import { Account, Address, Operation, SorobanDataBuilder, TransactionBuilder, xdr } from '@stellar/stellar-sdk/base';
import { type ChainConfig, feeLimits } from './config.ts';
import { FeeTooHighError, inclusionFee } from './fees.ts';
import { type ClassicAccount, ContractCallError, archivedEntriesOf, isContractCodeKey, readClassicAccount } from './read.ts';
import type { SimulateResult } from './rpc.ts';
import { fromSdkScVal, toSdkScVal } from './sdk.ts';
import { FeeAccountMissingError, type FeePayer, type TxRecord, buildSignedRecord, nextSequence } from './tx.ts';

export interface ContractCall {
  readonly contract: string;
  readonly fn: string;
  readonly args: readonly ScVal[];
}

/** What a signer of the smart account is asked to sign. */
export interface AuthorizationRequest {
  readonly account: string;
  /** The authorisation digest (section 10): the WebAuthn challenge, the ML-DSA message. */
  readonly digest: Uint8Array;
  readonly contextRuleIds: readonly number[];
  readonly signatureExpirationLedger: number;
  /** The entry being signed, for display. */
  readonly entry: AuthEntry;
}

/** Signs for the smart account: returns each signer of the chosen rule with its `sig_data`. */
export type AccountSigner = (request: AuthorizationRequest) => Promise<readonly SignerSignature[]>;

export interface AccountAuthorization {
  /** The smart account (`C…`). */
  readonly account: string;
  /** The rule that signs every invocation. */
  readonly ruleId: number;
  readonly sign: AccountSigner;
}

/**
 * The RPC prescribed a separate restore (`restorePreamble`). Refused: an RPC
 * of protocol 30 restores within the transaction; use another RPC.
 */
export class ArchivedEntriesError extends Error {
  readonly restorePreamble: { readonly minResourceFee: string; readonly transactionData: string };
  constructor(preamble: { minResourceFee: string; transactionData: string }) {
    super('the call touches archived ledger entries; restore them first');
    this.name = 'ArchivedEntriesError';
    this.restorePreamble = preamble;
  }
}

/** The authorisation asks for an address this call cannot sign for. */
export class ForeignAuthorizationError extends Error {
  readonly address: string;
  constructor(address: string) {
    super(`the call needs the authorisation of ${address}, which is not the account being used`);
    this.name = 'ForeignAuthorizationError';
    this.address = address;
  }
}

/**
 * An authorisation entry is not for the call that was asked for: its root
 * invocation is another call, it carries sub-invocations nobody expected, or
 * the account is asked to authorise more than once. Nothing was signed.
 */
export class AuthorizationMismatchError extends Error {
  readonly reason: 'root' | 'sub-invocations' | 'count';
  constructor(reason: 'root' | 'sub-invocations' | 'count') {
    super(
      reason === 'count'
        ? 'the call asks the account to authorise more than once'
        : reason === 'root'
          ? 'an authorisation entry is for another call than the one asked for'
          : 'an authorisation entry includes calls that were not asked for',
    );
    this.name = 'AuthorizationMismatchError';
    this.reason = reason;
  }
}

/**
 * The call would restore archived contract code: the code all wallets share
 * has lapsed. Its rent is not one wallet's to pay; whoever runs the wallet
 * renews it. Nothing was signed.
 */
export class SharedCodeArchivedError extends Error {
  /** Base64 `LedgerKey`s of the archived code. */
  readonly keys: readonly string[];
  constructor(keys: readonly string[]) {
    super('the call would restore archived contract code that every wallet shares');
    this.name = 'SharedCodeArchivedError';
    this.keys = keys;
  }
}

/** The authorisation, or the envelope, would already be past its last ledger. */
export class AuthorizationExpiredError extends Error {
  readonly ledger: number;
  constructor(ledger: number) {
    super(`the authorisation expired at ledger ${ledger}`);
    this.name = 'AuthorizationExpiredError';
    this.ledger = ledger;
  }
}

/** The authorisation tree a call should produce: the call itself, with the sub-invocations the caller expects. */
export interface ExpectedAuthorization {
  readonly call: ContractCall;
  /** Default none. */
  readonly subInvocations?: readonly AuthorizedInvocation[];
}

/** A call as an authorisation entry has it, with the calls inside it that are authorised too. */
export function invocationOf(call: ContractCall, subInvocations: readonly AuthorizedInvocation[] = []): AuthorizedInvocation {
  return {
    function: { type: 'contractFn', contract: scAddressFromStrKey(call.contract), functionName: call.fn, args: call.args },
    subInvocations,
  };
}

/**
 * Checks entries against the call before anything is signed: every entry's
 * root invocation is the call (contract, function, arguments, compared as
 * XDR), its sub-invocations exactly the expected ones (none by default), and
 * entries with address credentials are exactly one for `account` when it is
 * given, none otherwise (any other address is a `ForeignAuthorizationError`).
 */
export function checkAuthorizationEntries(entries: readonly AuthEntry[], expected: ExpectedAuthorization, account: string | undefined): void {
  const subs = expected.subInvocations ?? [];
  const want = encodeInvocation(invocationOf(expected.call, subs));
  const wantRootOnly = encodeInvocation(invocationOf(expected.call));
  let addressEntries = 0;
  for (const entry of entries) {
    const c = entry.credentials;
    if (c.type !== 'sourceAccount') {
      const address = scAddressToStrKey(c.address);
      if (account === undefined || address !== account) throw new ForeignAuthorizationError(address);
      addressEntries++;
    }
    if (!equalBytes(encodeInvocation(entry.rootInvocation), want)) {
      const rootOnly = encodeInvocation({ function: entry.rootInvocation.function, subInvocations: [] });
      throw new AuthorizationMismatchError(equalBytes(rootOnly, wantRootOnly) ? 'sub-invocations' : 'root');
    }
  }
  // With an account to authorise, exactly its one entry: none would leave nothing to sign and a call bound to fail.
  if (addressEntries > 1 || (account !== undefined && addressEntries !== 1)) throw new AuthorizationMismatchError('count');
}

export interface RestoreInfo {
  /** How many archived entries the transaction restores. */
  readonly entries: number;
  /** Base64 `LedgerKey`s of those entries. */
  readonly keys: readonly string[];
  /** What restoring them alone would cost (a restore transaction's resource fee, in stroops): the extra cost to show. */
  readonly estimatedFee: bigint | null;
}

export interface PreparedCall {
  readonly record: TxRecord;
  /** Archived entries this transaction restores, or null when there are none. */
  readonly restore: RestoreInfo | null;
  /** What the call returned in the final simulation. */
  readonly simulatedResult: ScVal | null;
  /** The signed authorisation entries, base64 (also inside the record's operation). */
  readonly signedEntries: readonly string[];
  /** Resource fee of the final simulation, stroops. */
  readonly resourceFee: bigint;
}

function hostFunction(call: ContractCall): xdr.HostFunction {
  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(call.contract).toScAddress(),
      functionName: call.fn,
      args: call.args.map(toSdkScVal),
    }),
  );
}

function invokeOp(call: ContractCall, auth: readonly AuthEntry[]): xdr.Operation {
  return Operation.invokeHostFunction({
    func: hostFunction(call),
    auth: auth.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(encodeAuthEntry(a))),
  });
}

async function simulate(
  cfg: ChainConfig,
  source: string,
  sequence: bigint,
  op: xdr.Operation,
  fn: string,
  authMode?: 'enforce',
): Promise<SimulateResult> {
  const tx = new TransactionBuilder(new Account(source, (sequence - 1n).toString()), {
    fee: String(cfg.baseFee ?? 100),
    networkPassphrase: cfg.networkPassphrase,
  })
    .addOperation(op)
    .setTimeout(0)
    .build();
  const sim = await cfg.rpc.simulateTransaction(tx.toXDR(), authMode === undefined ? {} : { authMode });
  if (sim.restorePreamble !== undefined) throw new ArchivedEntriesError(sim.restorePreamble);
  if (sim.error !== undefined || sim.results?.[0] === undefined) {
    throw new ContractCallError(fn, sim.error ?? 'no result', sim.events ?? []);
  }
  return sim;
}

/**
 * Signs the account's entry of a recorded simulation, after
 * `checkAuthorizationEntries` (nothing is signed when it refuses). Entries
 * with source-account credentials are kept as they are (the envelope's
 * signature covers them).
 */
export async function signEntries(
  cfg: ChainConfig,
  entries: readonly AuthEntry[],
  signatureExpirationLedger: number,
  authorization: AccountAuthorization | undefined,
  expected: ExpectedAuthorization,
): Promise<AuthEntry[]> {
  checkAuthorizationEntries(entries, expected, authorization?.account);
  const out: AuthEntry[] = [];
  for (const entry of entries) {
    if (entry.credentials.type === 'sourceAccount' || authorization === undefined) {
      out.push(entry);
      continue;
    }
    const prepared = prepareAuthEntry(withNonce(entry, randomNonce()), {
      networkPassphrase: cfg.networkPassphrase,
      account: authorization.account,
      signatureExpirationLedger,
      contextRuleIds: sameRuleForEveryInvocation(entry.rootInvocation, authorization.ruleId),
      expectedInvocation: invocationOf(expected.call, expected.subInvocations ?? []),
    });
    const signatures = await authorization.sign({
      account: authorization.account,
      digest: prepared.digest,
      contextRuleIds: prepared.contextRuleIds,
      signatureExpirationLedger,
      entry: prepared.entry,
    });
    out.push(completeAuthEntry(prepared, signatures));
  }
  return out;
}

export interface PrepareCallOptions {
  readonly feePayer: FeePayer;
  readonly call: ContractCall;
  /** How the smart account signs. Omit for calls that need no account authorisation. */
  readonly authorization?: AccountAuthorization;
  /** Pre-signed entries to use instead of simulating and signing (for example the passkey's check signed when creating a wallet). They are checked against the call too. */
  readonly presignedEntries?: readonly AuthEntry[];
  /** Sub-invocations the account's entry must carry, exactly. Default none: an entry with any is refused. */
  readonly expectedSubInvocations?: readonly AuthorizedInvocation[];
  /**
   * How long the authorisation and the envelope are valid. Default 60 ledgers
   * (about five minutes); with pre-signed entries, as long as they are.
   */
  readonly validForLedgers?: number;
  readonly label: string;
  /** The most the transaction may cost, stroops. Default `feeLimits(cfg).call`; more only when the person agreed to the amount. */
  readonly maxFee?: bigint;
  /** No longer used: a separate restore is refused (`ArchivedEntriesError`). */
  readonly onRestore?: (record: TxRecord) => void | Promise<void>;
  /** Time bounds to keep on the envelope, unix seconds (maxTime 0: none): a site's, for a call it asked for. Default none. */
  readonly timeBounds?: { readonly minTime: bigint; readonly maxTime: bigint };
  /** Ledger bounds to keep within (maxLedger 0: no upper end of its own): a site's. The envelope's last ledger is never later than `maxLedger`. */
  readonly ledgerBounds?: { readonly minLedger: number; readonly maxLedger: number };
}

/** The first simulation alone: the authorisation entries a call needs, unsigned, as the RPC returns them. */
export async function recordAuthorization(cfg: ChainConfig, params: { readonly source: string; readonly call: ContractCall }): Promise<AuthEntry[]> {
  const sequence = await nextSequence(cfg, params.source);
  const sim = await simulate(cfg, params.source, sequence, invokeOp(params.call, []), params.call.fn);
  return (sim.results?.[0]?.auth ?? []).map((a) => decodeAuthEntry(base64Decode(a)));
}

/**
 * Builds, simulates, signs and assembles a contract call. Store the record,
 * then submit it. Throws `AuthorizationMismatchError`, `FeeTooHighError`,
 * `SharedCodeArchivedError` or `ArchivedEntriesError` when the network's
 * answer is not one to sign.
 */
export async function prepareContractCall(cfg: ChainConfig, options: PrepareCallOptions): Promise<PreparedCall> {
  // A failure after the account signed carries that signature's nonce and expiry (`signedAuthorizationOf`).
  const holder = { signed: options.presignedEntries === undefined ? null : signedOf(options.presignedEntries) };
  try {
    return await prepareOnce(cfg, options, holder);
  } catch (e) {
    if (holder.signed !== null && typeof e === 'object' && e !== null && !(SIGNED in e)) {
      Object.defineProperty(e, SIGNED, { value: holder.signed, enumerable: false });
    }
    throw e;
  }
}

/** What restoring `keys` alone would cost: the resource fee of a simulated restore transaction. */
export async function estimateRestoreFee(cfg: ChainConfig, source: string, keys: readonly string[]): Promise<bigint | null> {
  if (keys.length === 0) return 0n;
  try {
    const sequence = await nextSequence(cfg, source);
    const data = new SorobanDataBuilder().setReadWrite(keys.map((k) => xdr.LedgerKey.fromXDR(k, 'base64'))).build();
    const tx = new TransactionBuilder(new Account(source, (sequence - 1n).toString()), {
      fee: String(cfg.baseFee ?? 100),
      networkPassphrase: cfg.networkPassphrase,
    })
      .addOperation(Operation.restoreFootprint({}))
      .setSorobanData(data)
      .setTimeout(0)
      .build();
    const sim = await cfg.rpc.simulateTransaction(tx.toXDR());
    return sim.error === undefined && sim.minResourceFee !== undefined ? BigInt(sim.minResourceFee) : null;
  } catch {
    return null;
  }
}

/** The highest nonce of the library's own, and the highest it takes over: 63 bits, never negative. */
export const MAX_NONCE = 0x7fffffffffffffffn;

/**
 * The longest a call that takes over a nonce may stay valid, in ledgers
 * (about an hour), and the most a site may ask for too. No longer than any
 * network remembers a used nonce at the least (720 ledgers on testnet, 17 280
 * on mainnet): were the earlier authorisation used and its nonce forgotten
 * while the later one is still valid, both could be applied.
 */
const REPLACEMENT_MAX_LEDGERS = 720;

/** What a recording simulation says the call costs and restores, as far as it can tell before signing. */
interface FirstLook {
  readonly resourceFee: bigint;
  readonly archivedEntries: string[];
}

const randomNonce = (): bigint => new DataView(secureRandomBytes(8).buffer).getBigUint64(0) & MAX_NONCE;

/**
 * The entry with a nonce of our choosing. The RPC's could be one already
 * used, which would make the call fail and `nonceState` report an action that
 * never happened as used. The second simulation, which runs with the signed
 * entries, gives the footprint for this nonce.
 */
function withNonce(entry: AuthEntry, nonce: bigint): AuthEntry {
  const c = entry.credentials;
  return c.type === 'sourceAccount' ? entry : { ...entry, credentials: { ...c, nonce } };
}

/**
 * Checked on the first simulation, before anyone signs: archived shared code
 * and a fee over the limit stop the call here, so that no signed
 * authorisation exists for a call that cannot go ahead. The first simulation
 * does not run the verifiers, so the final fee is somewhat higher; it is
 * checked again before the fee payer signs.
 */
async function firstLook(cfg: ChainConfig, sim: SimulateResult, maxFee: bigint): Promise<FirstLook> {
  const archivedEntries = archivedEntriesOf(sim.transactionData);
  const code = archivedEntries.filter(isContractCodeKey);
  if (code.length > 0) throw new SharedCodeArchivedError(code);
  let resourceFee: bigint;
  if (sim.transactionData !== undefined) resourceFee = BigInt(xdr.SorobanTransactionData.fromXDR(sim.transactionData, 'base64').resourceFee);
  else if (/^\d{1,19}$/.test(sim.minResourceFee ?? '')) resourceFee = BigInt(sim.minResourceFee as string);
  // Nothing to judge the fee by: not a reason to ask anyone to sign.
  else throw new ContractCallError('simulation', 'the simulation gave no resource fee', sim.events ?? []);
  const fee = resourceFee + (await inclusionFee(cfg, { soroban: true, operations: 1 }));
  if (fee > maxFee) throw new FeeTooHighError(fee, maxFee);
  return { resourceFee, archivedEntries };
}

/** The account's signed authorisation in a call that failed after signing: it stays usable until `expirationLedger`. */
export interface SignedAuthorization {
  readonly account: string;
  readonly nonce: bigint;
  readonly expirationLedger: number;
}

const SIGNED = 'signedAuthorization';

/**
 * The signed authorisation an error of `prepareContractCall` or
 * `completeContractCall` left behind, or null when nothing was signed. Until
 * its expiration ledger, an identical retry could be applied besides it;
 * `nonceState` tells whether it was used.
 */
export function signedAuthorizationOf(error: unknown): SignedAuthorization | null {
  if (typeof error !== 'object' || error === null) return null;
  const v = (error as Record<string, unknown>)[SIGNED];
  return v === undefined ? null : (v as SignedAuthorization);
}

function signedOf(entries: readonly AuthEntry[]): SignedAuthorization | null {
  for (const e of entries) {
    const c = e.credentials;
    if (c.type !== 'sourceAccount' && c.signature.type !== 'void') {
      return { account: scAddressToStrKey(c.address), nonce: c.nonce, expirationLedger: c.signatureExpirationLedger };
    }
  }
  return null;
}

async function prepareOnce(cfg: ChainConfig, options: PrepareCallOptions, holder: { signed: SignedAuthorization | null }): Promise<PreparedCall> {
  const expected: ExpectedAuthorization = { call: options.call, subInvocations: options.expectedSubInvocations ?? [] };
  const presigned = options.presignedEntries;
  if (presigned !== undefined) {
    const c = presigned.find((e) => e.credentials.type !== 'sourceAccount')?.credentials;
    checkAuthorizationEntries(presigned, expected, c !== undefined && c.type !== 'sourceAccount' ? scAddressToStrKey(c.address) : undefined);
  }
  const [sequence, latest] = await Promise.all([nextSequence(cfg, options.feePayer.address), cfg.rpc.getLatestLedger()]);
  const source = options.feePayer.address;
  const presignedExpiry = (presigned ?? []).flatMap((e) => (e.credentials.type === 'sourceAccount' ? [] : [e.credentials.signatureExpirationLedger]));
  const expiration =
    options.validForLedgers === undefined && presignedExpiry.length > 0
      ? Math.min(...presignedExpiry)
      : latest.sequence + (options.validForLedgers ?? 60);

  let entries: AuthEntry[];
  if (presigned !== undefined) {
    entries = [...presigned];
  } else {
    const first = await simulate(cfg, source, sequence, invokeOp(options.call, []), options.call.fn);
    const recorded = (first.results?.[0]?.auth ?? []).map((a) => decodeAuthEntry(base64Decode(a)));
    checkAuthorizationEntries(recorded, expected, options.authorization?.account);
    await firstLook(cfg, first, options.maxFee ?? feeLimits(cfg).call);
    entries = await signEntries(cfg, recorded, expiration, options.authorization, expected);
  }
  holder.signed = signedOf(entries);
  return assemble(cfg, options, { source, sequence, latest: latest.sequence, expiration, entries });
}

/** After signing: the second simulation, the limits, the envelope. */
async function assemble(
  cfg: ChainConfig,
  options: PrepareCallOptions,
  params: { readonly source: string; readonly sequence: bigint; readonly latest: number; readonly expiration: number; readonly entries: AuthEntry[] },
): Promise<PreparedCall> {
  const { source, sequence, expiration, entries } = params;
  const latest = { sequence: params.latest };
  const siteMax = options.ledgerBounds !== undefined && options.ledgerBounds.maxLedger > 0 ? [options.ledgerBounds.maxLedger] : [];
  const maxLedger = Math.min(
    expiration,
    ...siteMax,
    ...entries.flatMap((e) => (e.credentials.type === 'sourceAccount' ? [] : [e.credentials.signatureExpirationLedger])),
  );
  // The envelope can be in ledger L only while L < maxLedger; the next ledger is latest + 1.
  if (maxLedger <= latest.sequence + 1) throw new AuthorizationExpiredError(maxLedger);

  const op = invokeOp(options.call, entries);
  // Enforced: the signed entries must be enough, as on the ledger.
  const second = await simulate(cfg, source, sequence, op, options.call.fn, 'enforce');
  if (second.transactionData === undefined) throw new ContractCallError(options.call.fn, 'no transaction data', second.events ?? []);
  const data = xdr.SorobanTransactionData.fromXDR(second.transactionData, 'base64');
  const resultXdr = second.results?.[0]?.xdr;
  const archived = archivedEntriesOf(second.transactionData);
  const code = archived.filter(isContractCodeKey);
  if (code.length > 0) throw new SharedCodeArchivedError(code);

  const record = await buildSignedRecord(
    cfg,
    {
      source,
      sequence,
      inclusionFee: await inclusionFee(cfg, { soroban: true, operations: 1 }),
      operations: [op],
      sorobanData: second.transactionData,
      maxLedger,
      firstLedger: latest.sequence,
      maxFee: options.maxFee ?? feeLimits(cfg).call,
      authExpirationLedger: entries.some((e) => e.credentials.type !== 'sourceAccount') ? maxLedger : null,
      restoredEntries: archived.length,
      label: options.label,
      ...(options.timeBounds === undefined ? {} : { timeBounds: options.timeBounds }),
      ...(options.ledgerBounds === undefined || options.ledgerBounds.minLedger === 0 ? {} : { minLedger: options.ledgerBounds.minLedger }),
    },
    options.feePayer,
  );
  return {
    record,
    restore: archived.length === 0 ? null : { entries: archived.length, keys: archived, estimatedFee: await estimateRestoreFee(cfg, source, archived) },
    simulatedResult: resultXdr ? fromSdkScVal(xdr.ScVal.fromXDR(resultXdr, 'base64')) : null,
    signedEntries: entries.map((e) => base64Encode(encodeAuthEntry(e))),
    resourceFee: data.resourceFee,
  };
}

/**
 * Simulates a call with pre-signed entries without submitting: the check,
 * when creating a wallet, that a key can sign. Throws `ContractCallError` when the account
 * refuses; the reason is in its events.
 */
export async function simulateSignedCall(
  cfg: ChainConfig,
  params: { readonly source: string; readonly call: ContractCall; readonly entries: readonly AuthEntry[] },
): Promise<ScVal | null> {
  const sim = await simulate(cfg, params.source, 1n, invokeOp(params.call, params.entries), params.call.fn, 'enforce');
  const xdrResult = sim.results?.[0]?.xdr;
  return xdrResult ? fromSdkScVal(xdr.ScVal.fromXDR(xdrResult, 'base64')) : null;
}

// ------------------------------------------------------------------ in two halves

/**
 * A contract call recorded and ready to sign, before any confirmation: the
 * first half of `prepareContractCall`. A wallet does this when its review
 * screen appears, so that the tap on "Confirm" can start the passkey prompt
 * at once with `digest` (browsers show the prompt only in direct answer to a
 * tap). Holds no secret; not meant to be stored.
 */
export interface UnsignedCall {
  readonly call: ContractCall;
  /** The fee account the simulation ran from. */
  readonly source: string;
  /** The same, as read for that simulation: tells whether it can pay. */
  readonly feeAccount?: ClassicAccount;
  readonly account: string;
  readonly ruleId: number;
  /** The latest ledger when it was simulated. */
  readonly recordedAt: number;
  /** The nonce in the account's entry. */
  readonly nonce: bigint;
  /** The ledger the authorisation expires at once signed. */
  readonly expiresAt: number;
  /** What the account's signers sign: the WebAuthn challenge, the ML-DSA message. */
  readonly digest: Uint8Array;
  /** The recorded entries in order; the account's is prepared, the others kept as they are. */
  readonly entries: readonly (AuthEntry | PreparedAuthEntry)[];
  /** The sub-invocations the account's entry was checked to carry. */
  readonly expectedSubInvocations?: readonly AuthorizedInvocation[];
  /**
   * The first simulation's resource fee, stroops: an estimate before the tap.
   * The final one is somewhat higher (it runs the verifiers too).
   */
  readonly resourceFee?: bigint;
  /** Base64 `LedgerKey`s of the archived entries the call will restore (and pay for). */
  readonly archivedEntries?: readonly string[];
  /** The fee limit the call was checked against, and is completed under. */
  readonly maxFee?: bigint;
}

/** Simulates a call and prepares the account's one authorisation entry. No signer is asked. */
export async function recordContractCall(
  cfg: ChainConfig,
  params: {
    readonly source: string;
    readonly call: ContractCall;
    /** The smart account and the rule that will sign. */
    readonly account: string;
    readonly ruleId: number;
    /** How long the authorisation stays valid. Default 120 ledgers (about ten minutes), time for a person to read and tap. */
    readonly validForLedgers?: number;
    /** Sub-invocations the account's entry must carry, exactly. Default none. */
    readonly expectedSubInvocations?: readonly AuthorizedInvocation[];
    /** The most the call may cost, stroops. Default `feeLimits(cfg).call`. Checked here already, before any signer. */
    readonly maxFee?: bigint;
    /**
     * An authorisation the account signed before and that can still be used:
     * this one takes over its nonce, so that at most one of the two is ever
     * applied, and expires no earlier than it (`expiresAt` may be later than
     * `validForLedgers` says). Refused when this one would be valid for more
     * than 720 ledgers. Ignored once the earlier one has expired: whether it
     * was applied before that is for the caller to find out first.
     */
    readonly replaces?: Pick<SignedAuthorization, 'nonce' | 'expirationLedger'>;
  },
): Promise<UnsignedCall> {
  if (params.replaces !== undefined) {
    const { nonce, expirationLedger } = params.replaces;
    if (nonce < 0n || nonce > MAX_NONCE) throw new Error('the nonce to take over is not between 0 and 2^63 - 1');
    // Not a number would read as expired, and the call get a nonce of its own.
    if (!Number.isSafeInteger(expirationLedger)) throw new Error('the authorisation to replace has no expiration ledger');
  }
  const fee = await readClassicAccount(cfg, params.source);
  if (fee.state !== 'live') throw new FeeAccountMissingError(params.source);
  const sim = await simulate(cfg, params.source, fee.value.sequence + 1n, invokeOp(params.call, []), params.call.fn);
  const recordedAt = sim.latestLedger;
  // Expired as `nonceState` has it.
  const replaces = params.replaces !== undefined && recordedAt <= params.replaces.expirationLedger ? params.replaces : undefined;
  const nonce = replaces?.nonce ?? randomNonce();
  const expiresAt = Math.max(recordedAt + (params.validForLedgers ?? 120), replaces?.expirationLedger ?? 0);
  if (replaces !== undefined && expiresAt > recordedAt + REPLACEMENT_MAX_LEDGERS) {
    throw new Error(`a call that replaces another cannot be valid for more than ${REPLACEMENT_MAX_LEDGERS} ledgers`);
  }
  const recorded = (sim.results?.[0]?.auth ?? []).map((a) => decodeAuthEntry(base64Decode(a)));
  checkAuthorizationEntries(recorded, { call: params.call, subInvocations: params.expectedSubInvocations ?? [] }, params.account);
  const maxFee = params.maxFee ?? feeLimits(cfg).call;
  const look = await firstLook(cfg, sim, maxFee);
  let digest: Uint8Array | null = null;
  const entries = recorded.map((entry): AuthEntry | PreparedAuthEntry => {
    if (entry.credentials.type === 'sourceAccount') return entry;
    const prepared = prepareAuthEntry(withNonce(entry, nonce), {
      networkPassphrase: cfg.networkPassphrase,
      account: params.account,
      signatureExpirationLedger: expiresAt,
      contextRuleIds: sameRuleForEveryInvocation(entry.rootInvocation, params.ruleId),
      expectedInvocation: invocationOf(params.call, params.expectedSubInvocations ?? []),
    });
    digest = prepared.digest;
    return prepared;
  });
  if (digest === null) throw new Error('the call needs no authorisation from the account');
  return {
    call: params.call,
    source: params.source,
    feeAccount: fee.value,
    account: params.account,
    ruleId: params.ruleId,
    recordedAt,
    nonce,
    expiresAt,
    digest,
    entries,
    expectedSubInvocations: params.expectedSubInvocations ?? [],
    resourceFee: look.resourceFee,
    archivedEntries: look.archivedEntries,
    ...(params.maxFee === undefined ? {} : { maxFee }),
  };
}

/**
 * The second half, after the signers signed `unsigned.digest`: puts the
 * signatures in, simulates again for the real cost, assembles, and has the
 * fee payer sign. Store the record, then submit it.
 */
export function completeContractCall(
  cfg: ChainConfig,
  unsigned: UnsignedCall,
  signatures: readonly SignerSignature[],
  options: {
    readonly feePayer: FeePayer;
    readonly label: string;
    readonly maxFee?: bigint;
    readonly timeBounds?: PrepareCallOptions['timeBounds'];
    readonly ledgerBounds?: PrepareCallOptions['ledgerBounds'];
  },
): Promise<PreparedCall> {
  const entries = unsigned.entries.map((e) => ('digest' in e ? completeAuthEntry(e, [...signatures]) : e));
  return prepareContractCall(cfg, {
    feePayer: options.feePayer,
    call: unsigned.call,
    presignedEntries: entries,
    expectedSubInvocations: unsigned.expectedSubInvocations ?? [],
    // No validForLedgers: the envelope stays valid as long as the authorisation inside it.
    label: options.label,
    ...(options.timeBounds === undefined ? {} : { timeBounds: options.timeBounds }),
    ...(options.ledgerBounds === undefined ? {} : { ledgerBounds: options.ledgerBounds }),
    ...(options.maxFee !== undefined ? { maxFee: options.maxFee } : unsigned.maxFee !== undefined ? { maxFee: unsigned.maxFee } : {}),
  });
}

/** `batch(ops, keeper)` on an account, as a call. */
export function batchCall(account: string, ops: readonly Op[], keeperRuleId: number): ContractCall {
  return { contract: account, fn: 'batch', args: batchArgs(ops, keeperRuleId) };
}

/**
 * Installs contract code, paid by the fee payer: for tools and test networks
 * (an account upgraded to code the wallet does not know, for example).
 */
export async function prepareUploadWasm(
  cfg: ChainConfig,
  params: { readonly feePayer: FeePayer; readonly wasm: Uint8Array; readonly maxFee?: bigint },
): Promise<TxRecord> {
  const source = params.feePayer.address;
  const [sequence, latest] = await Promise.all([nextSequence(cfg, source), cfg.rpc.getLatestLedger()]);
  const op = Operation.uploadContractWasm({ wasm: params.wasm as Parameters<typeof Operation.uploadContractWasm>[0]['wasm'] });
  const sim = await simulate(cfg, source, sequence, op, 'upload');
  if (sim.transactionData === undefined) throw new ContractCallError('upload', 'no transaction data', sim.events ?? []);
  return buildSignedRecord(
    cfg,
    {
      source,
      sequence,
      inclusionFee: await inclusionFee(cfg, { soroban: true, operations: 1 }),
      operations: [op],
      sorobanData: sim.transactionData,
      maxLedger: latest.sequence + 60,
      firstLedger: latest.sequence,
      maxFee: params.maxFee ?? UPLOAD_MAX_FEE,
      label: 'upload-wasm',
    },
    params.feePayer,
  );
}

/** Installing code is for tools and test networks; 50 XLM covers a large contract. */
const UPLOAD_MAX_FEE = 500_000_000n;

// ------------------------------------------------------------------ calls a site asks for

/**
 * A call a site asked the wallet to pay for, recorded: what the network says
 * it needs authorised, before anyone signs. Unlike `recordContractCall`, the
 * account's entry carries whatever sub-invocations the call makes (they are
 * shown to the person, not expected in advance), and a call that needs
 * nothing from the account is allowed: the fee account only pays.
 */
export interface OpenCall {
  readonly call: ContractCall;
  /** The fee account the simulation ran from. */
  readonly source: string;
  readonly account: string;
  /** The account's one entry, unsigned, with a nonce of the wallet's own; null when the call needs nothing from the account. */
  readonly entry: AuthEntry | null;
  /** The latest ledger when it was simulated. */
  readonly recordedAt: number;
  /** The recording simulation's resource fee, stroops: an estimate before the tap. */
  readonly resourceFee: bigint;
  /** Base64 `LedgerKey`s of archived entries the call restores (and pays for). */
  readonly archivedEntries: readonly string[];
  /** The fee limit the call was checked against, and is completed under. */
  readonly maxFee: bigint;
  /** The recording simulation's base64 `DiagnosticEvent`s, for `readTrace`. */
  readonly events: readonly string[];
}

/**
 * Records a call a site asked for. Refused before anyone signs: an entry with
 * source-account credentials (the fee account's signature on the envelope
 * would authorise it: `ForeignAuthorizationError` with the source), an entry
 * for any address but `account` (`ForeignAuthorizationError`), more than one
 * entry for the account or one whose root is not the call
 * (`AuthorizationMismatchError`), a fee over the limit, archived shared code.
 * Recording runs in the default mode: authorisation that is not at the root
 * of the call fails the simulation (`ContractCallError`).
 */
export async function recordOpenCall(
  cfg: ChainConfig,
  params: { readonly source: string; readonly call: ContractCall; readonly account: string; readonly maxFee?: bigint },
): Promise<OpenCall> {
  const sequence = await nextSequence(cfg, params.source);
  const sim = await simulate(cfg, params.source, sequence, invokeOp(params.call, []), params.call.fn);
  const recorded = (sim.results?.[0]?.auth ?? []).map((a) => decodeAuthEntry(base64Decode(a)));
  const root = encodeInvocation(invocationOf(params.call));
  let entry: AuthEntry | null = null;
  for (const e of recorded) {
    const c = e.credentials;
    if (c.type === 'sourceAccount') throw new ForeignAuthorizationError(params.source);
    const address = scAddressToStrKey(c.address);
    if (address !== params.account) throw new ForeignAuthorizationError(address);
    if (entry !== null) throw new AuthorizationMismatchError('count');
    if (!equalBytes(encodeInvocation({ function: e.rootInvocation.function, subInvocations: [] }), root)) throw new AuthorizationMismatchError('root');
    entry = withNonce(e, randomNonce());
  }
  const maxFee = params.maxFee ?? feeLimits(cfg).call;
  const look = await firstLook(cfg, sim, maxFee);
  return { call: params.call, source: params.source, account: params.account, entry, recordedAt: sim.latestLedger, resourceFee: look.resourceFee, archivedEntries: look.archivedEntries, maxFee, events: sim.events ?? [] };
}

/** The decimals a token contract gives for itself, `source` the account simulated from; null for an answer that is not a u32 of at most 38 (an i128 holds no more digits). */
export async function readTokenDecimals(cfg: ChainConfig, source: string, contract: string): Promise<number | null> {
  const sim = await simulate(cfg, source, 1n, invokeOp({ contract, fn: 'decimals', args: [] }, []), 'decimals');
  const result = sim.results?.[0]?.xdr;
  const value = result ? fromSdkScVal(xdr.ScVal.fromXDR(result, 'base64')) : null;
  return value?.type === 'u32' && value.value <= 38 ? value.value : null;
}

/**
 * An open call ready for the account's signers: its entry prepared for
 * `ruleId`, valid until `expiresAt`. Local, no network: it can be done again
 * with another rule (the passkey chosen) or a later expiry, keeping the nonce.
 */
export function openCallToSign(cfg: ChainConfig, open: OpenCall, ruleId: number, expiresAt: number): UnsignedCall {
  if (open.entry === null || open.entry.credentials.type === 'sourceAccount') throw new Error('the call needs no authorisation from the account');
  const prepared = prepareAuthEntry(open.entry, {
    networkPassphrase: cfg.networkPassphrase,
    account: open.account,
    signatureExpirationLedger: expiresAt,
    contextRuleIds: sameRuleForEveryInvocation(open.entry.rootInvocation, ruleId),
    expectedInvocation: open.entry.rootInvocation,
  });
  return {
    call: open.call,
    source: open.source,
    account: open.account,
    ruleId,
    recordedAt: open.recordedAt,
    nonce: open.entry.credentials.nonce,
    expiresAt,
    digest: prepared.digest,
    entries: [prepared],
    expectedSubInvocations: open.entry.rootInvocation.subInvocations,
    resourceFee: open.resourceFee,
    archivedEntries: open.archivedEntries,
    maxFee: open.maxFee,
  };
}

/**
 * An open call that needs nothing from the account, assembled: simulated
 * again (authorisation enforced, so a call that now needs some fails) and
 * signed by the fee payer. Valid for `validForLedgers` (default 60).
 */
export function completeFeeOnlyCall(
  cfg: ChainConfig,
  open: OpenCall,
  options: {
    readonly feePayer: FeePayer;
    readonly label: string;
    readonly validForLedgers?: number;
    readonly timeBounds?: PrepareCallOptions['timeBounds'];
    readonly ledgerBounds?: PrepareCallOptions['ledgerBounds'];
  },
): Promise<PreparedCall> {
  if (open.entry !== null) throw new Error('the call needs the account’s authorisation');
  return prepareContractCall(cfg, {
    feePayer: options.feePayer,
    call: open.call,
    presignedEntries: [],
    validForLedgers: options.validForLedgers ?? 60,
    label: options.label,
    maxFee: open.maxFee,
    ...(options.timeBounds === undefined ? {} : { timeBounds: options.timeBounds }),
    ...(options.ledgerBounds === undefined ? {} : { ledgerBounds: options.ledgerBounds }),
  });
}
