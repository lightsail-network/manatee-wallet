/**
 * Requests from a site, through the wallet's authorisation page: the
 * operation a site asks the wallet to build a transaction around, pay for
 * and send (`submitOperations`), the authorisation preimage it asks the
 * account to sign (`signAuthEntry`), and the checks they pass before
 * anything is shown to the person.
 *
 * Of an operation the wallet keeps only the contract call, the time bounds
 * and the ledger bounds (which it may only narrow): the source is its fee
 * account, and it records the authorisation and sets the sequence number,
 * the fee and the resources itself. Nothing the fee account signs may
 * authorise anything: no source-account credentials, no operation but the
 * one contract call. No call in what the wallet authorises may touch the
 * account itself, the contracts its rules rely on, or the wallet's own
 * public contracts.
 */
import {
  type AccountView,
  type AuthEntry,
  type AuthorizedInvocation,
  XdrError,
  base64Decode,
  decodeAuthEntry,
  decodeScVal,
  encodeContractAddress,
  encodeAccountAddress,
  equalBytes,
  invocationsInPreOrder,
  scAddressToStrKey,
  type ScAddress,
  type ScVal,
  decodeXdr,
  networkId,
  readInvocation,
  readScAddress,
  signaturePayload,
  encodeXdr,
  writeInvocation,
  writeScAddress,
  base64Encode,
  encodeAuthEntry,
} from '@manatee/core';
import { Address, Operation, xdr } from '@stellar/stellar-sdk/base';
import { toSdkScVal } from './sdk.ts';
import type { ChainConfig } from './config.ts';
import type { ContractCall } from './invoke.ts';
import { nonceLedgerKey } from './read.ts';
import { recordAuthorizations } from './submit.ts';
import type { TxRecord } from './tx.ts';

/** Why a site's request is refused: stable tokens, as the popup protocol's `reason`. */
export type SiteRefusal =
  | 'invalid-xdr'
  | 'invalid-transaction'
  | 'forbidden-invocation'
  | 'network-mismatch'
  | 'address-mismatch'
  | 'unsupported-option'
  | 'expired'
  | 'expiry-too-long';

/** A site's request the wallet will not take: `reason` says why. Nothing was shown or signed. */
export class SiteRequestError extends Error {
  readonly reason: SiteRefusal;
  constructor(reason: SiteRefusal, message: string) {
    super(message);
    this.name = 'SiteRequestError';
    this.reason = reason;
  }
}

const refuse = (reason: SiteRefusal, message: string): never => {
  throw new SiteRequestError(reason, message);
};

/** The most base64 characters of XDR read from a site: well above the network's largest transaction. */
export const SITE_XDR_LIMIT = 200_000;

/** The most operations read from a site's list: past this, it is refused before any is decoded. */
export const SITE_OPERATIONS_LIMIT = 100;

/** What this wallet keeps of a site's operation: the transaction it builds around it carries this call and stays within these bounds. */
export interface SiteTransaction {
  readonly call: ContractCall;
  /** The host function as the site sent it, XDR: the transaction the wallet signs carries exactly these bytes. */
  readonly hostFunction: Uint8Array;
  /** Unix seconds; maxTime 0 is no upper bound. Null: the site set none. */
  readonly timeBounds: { readonly minTime: bigint; readonly maxTime: bigint } | null;
  /** maxLedger 0 is no upper bound. Null: the site set none. */
  readonly ledgerBounds: { readonly minLedger: number; readonly maxLedger: number } | null;
}

function siteBytes(text: unknown): Uint8Array {
  if (typeof text !== 'string' || text.length === 0 || text.length > SITE_XDR_LIMIT) return refuse('invalid-xdr', 'not a base64 XDR string of a sensible size');
  try {
    return base64Decode(text);
  } catch {
    return refuse('invalid-xdr', 'not base64');
  }
}

/** The wire objects of the envelope parts read here (`toXdrObject()`), typed as far as they are read. */
interface WireTx {
  sourceAccount: { type: number; ed25519?: Uint8Array };
  memo: { type: number };
  cond: WireCond;
  operations: WireOperation[];
}
interface WireOperation {
  sourceAccount: unknown;
  body: { type: number; invokeHostFunctionOp?: { hostFunction: WireHostFunction; auth: unknown[] } };
}
type WireCond =
  | { type: 0 }
  | { type: 1; timeBounds: { minTime: bigint; maxTime: bigint } }
  | {
      type: 2;
      v2: {
        timeBounds: { minTime: bigint; maxTime: bigint } | null;
        ledgerBounds: { minLedger: number; maxLedger: number } | null;
        minSeqNum: bigint | null;
        minSeqAge: bigint;
        minSeqLedgerGap: number;
        extraSigners: unknown[];
      };
    };
interface WireHostFunction {
  type: number;
  invokeContract?: { contractAddress: { type: number; contractId?: Uint8Array }; functionName: unknown; args: unknown[] };
}

const ENVELOPE_TYPE_TX = 2;
const KEY_TYPE_ED25519 = 0;
const MEMO_NONE = 0;
const INVOKE_HOST_FUNCTION = 24;
const HOST_FUNCTION_INVOKE_CONTRACT = 0;
const SC_ADDRESS_CONTRACT = 1;

function envelopeTx(env: xdr.TransactionEnvelope): WireTx | null {
  const wire = env.toXdrObject() as { type: number; v1?: { tx: unknown } };
  if (wire.type !== ENVELOPE_TYPE_TX || wire.v1 === undefined) return null;
  return wire.v1.tx as WireTx;
}

/**
 * Reads what a site hands over with `submitOperations` (the operations, and
 * the transaction's memo and preconditions, each base64 XDR) into a
 * `SiteTransaction`: the wallet builds the transaction around it. Refuses
 * (`SiteRequestError`): an empty list or anything that does not parse
 * (`invalid-xdr`); more than `SITE_OPERATIONS_LIMIT` items, before any is
 * read, more than one operation, or anything but an
 * `InvokeHostFunction` calling a contract, or preconditions beyond time and
 * ledger bounds (`unsupported-option`); an operation with a source of its own,
 * or a memo other than none (`invalid-transaction`). Entries: one with
 * source-account credentials is `invalid-transaction`, one already signed by
 * any address `unsupported-option`; credentials with delegates
 * `unsupported-option`; unsigned ones are ignored (the wallet records the
 * authorisation itself).
 */
export function readSiteOperations(params: { readonly operations: unknown; readonly memo?: unknown; readonly preconditions?: unknown }): SiteTransaction {
  const list = params.operations;
  if (!Array.isArray(list) || list.length === 0) return refuse('invalid-xdr', 'operations must be a non-empty array of base64 XDR Operations');
  // Counted before any is decoded: a long list is not read at all.
  if (list.length > SITE_OPERATIONS_LIMIT) return refuse('unsupported-option', 'Manatee Wallet takes exactly one operation: an InvokeHostFunction calling a contract');
  const operations = list.map((text: unknown) => {
    const bytes = siteBytes(text);
    try {
      return xdr.Operation.fromXDR(bytes).toXdrObject() as unknown as WireOperation;
    } catch {
      return refuse('invalid-xdr', 'not an Operation');
    }
  });

  if (params.memo !== undefined) {
    const bytes = siteBytes(params.memo);
    let memo: { type: number };
    try {
      memo = xdr.Memo.fromXDR(bytes).toXdrObject() as unknown as { type: number };
    } catch {
      return refuse('invalid-xdr', 'not a Memo');
    }
    if (memo.type !== MEMO_NONE) return refuse('invalid-transaction', 'a memo is not taken with a contract call');
  }

  let bounds: Pick<SiteTransaction, 'timeBounds' | 'ledgerBounds'> = { timeBounds: null, ledgerBounds: null };
  if (params.preconditions !== undefined) {
    const bytes = siteBytes(params.preconditions);
    let cond: WireCond;
    try {
      cond = xdr.Preconditions.fromXDR(bytes).toXdrObject() as unknown as WireCond;
    } catch {
      return refuse('invalid-xdr', 'not Preconditions');
    }
    bounds = preconditions(cond, 'unsupported-option');
  }

  if (operations.length !== 1) return refuse('unsupported-option', 'Manatee Wallet takes exactly one operation: an InvokeHostFunction calling a contract');
  return { ...siteCall(operations[0] as WireOperation), ...bounds };
}

/**
 * The contract call of one operation a site sent: an `InvokeHostFunction`
 * calling a contract, with no source of its own. Another kind of operation or
 * host function is `unsupported-option`; a source, or a call that does not
 * read as one, `invalid-transaction`. Entries: as `readSiteOperations` says.
 */
function siteCall(op: WireOperation): Pick<SiteTransaction, 'call' | 'hostFunction'> {
  if (op.sourceAccount !== null && op.sourceAccount !== undefined) return refuse('invalid-transaction', 'the operation must not have a source of its own');
  const invoke = op.body.invokeHostFunctionOp;
  if (op.body.type !== INVOKE_HOST_FUNCTION || invoke === undefined) return refuse('unsupported-option', 'only a contract call is taken');
  const fn = invoke.hostFunction;
  const args = fn.invokeContract;
  if (fn.type !== HOST_FUNCTION_INVOKE_CONTRACT || args === undefined) return refuse('unsupported-option', 'only a call to a contract is taken');
  const address = args.contractAddress;
  if (address.type !== SC_ADDRESS_CONTRACT || address.contractId === undefined) return refuse('invalid-transaction', 'the call is not on a contract');
  const contract = encodeContractAddress(new Uint8Array(address.contractId));
  // An XDR string: its bytes (a symbol is ASCII; anything else is refused below).
  const name = args.functionName as unknown;
  const nameBytes = name instanceof Uint8Array ? name : typeof name === 'object' && name !== null && (name as { bytes?: unknown }).bytes instanceof Uint8Array ? (name as { bytes: Uint8Array }).bytes : null;
  const fnName = typeof name === 'string' ? name : nameBytes !== null && nameBytes.length <= 32 ? String.fromCharCode(...nameBytes) : '';
  if (!/^[A-Za-z0-9_]{1,32}$/.test(fnName)) return refuse('invalid-transaction', 'invalid function name');

  for (const entry of invoke.auth) {
    let decoded: AuthEntry;
    try {
      decoded = decodeAuthEntry(xdr.SorobanAuthorizationEntry.fromXdrObject(entry as Parameters<typeof xdr.SorobanAuthorizationEntry.fromXdrObject>[0]).toXDR());
    } catch (e) {
      return refuse(e instanceof XdrError && /type 3/.test(e.message) ? 'unsupported-option' : 'invalid-xdr', 'an authorisation entry cannot be read');
    }
    // As SEP-43's submitOperations says: an entry that would act as the account that pays breaks its rules (-3);
    // one signed already is another path (-5).
    const c = decoded.credentials;
    if (c.type === 'sourceAccount') return refuse('invalid-transaction', 'an authorisation entry with source-account credentials is not taken');
    if (c.signature.type !== 'void') return refuse('unsupported-option', 'the operation carries an authorisation already signed');
  }

  let callArgs: ScVal[];
  let hostFunction: Uint8Array;
  try {
    callArgs = args.args.map((a) => decodeScVal(xdr.ScVal.fromXdrObject(a as Parameters<typeof xdr.ScVal.fromXdrObject>[0]).toXDR()));
    hostFunction = xdr.HostFunction.fromXdrObject(fn as Parameters<typeof xdr.HostFunction.fromXdrObject>[0]).toXDR();
  } catch {
    return refuse('invalid-xdr', 'the call’s arguments cannot be read');
  }
  return { call: { contract, fn: fnName, args: callArgs }, hostFunction };
}

/** Time and ledger bounds; any other precondition is refused with `notTaken`. */
function preconditions(cond: WireCond, notTaken: SiteRefusal): Pick<SiteTransaction, 'timeBounds' | 'ledgerBounds'> {
  const time = (t: { minTime: bigint; maxTime: bigint }) => ({ minTime: BigInt(t.minTime), maxTime: BigInt(t.maxTime) });
  switch (cond.type) {
    case 0:
      return { timeBounds: null, ledgerBounds: null };
    case 1:
      return { timeBounds: time(cond.timeBounds), ledgerBounds: null };
    case 2: {
      const v2 = cond.v2;
      if (v2.minSeqNum !== null && v2.minSeqNum !== undefined) return refuse(notTaken, 'minSeqNum is not taken');
      if (BigInt(v2.minSeqAge) !== 0n || v2.minSeqLedgerGap !== 0) return refuse(notTaken, 'minSeqAge and minSeqLedgerGap are not taken');
      if (v2.extraSigners.length !== 0) return refuse(notTaken, 'extra signers are not taken');
      return {
        timeBounds: v2.timeBounds === null ? null : time(v2.timeBounds),
        ledgerBounds: v2.ledgerBounds === null ? null : { minLedger: v2.ledgerBounds.minLedger, maxLedger: v2.ledgerBounds.maxLedger },
      };
    }
    default:
      return refuse(notTaken, 'unknown preconditions');
  }
}

/** The latest time bound a transaction can be built with, unix seconds: what a JavaScript date holds (8.64e15 ms). */
export const SITE_TIME_LIMIT = 8_640_000_000_000n;

/**
 * Whether a site's transaction can still be used: its time and ledger bounds
 * leave room (`marginSeconds`, `marginLedgers`) for the person to read it and
 * for it to land. Bounds that only open in the future, close before they
 * open, or lie beyond `SITE_TIME_LIMIT` are refused as `invalid-transaction`,
 * past or nearly past ones as `expired`.
 */
export function checkSiteBounds(
  tx: Pick<SiteTransaction, 'timeBounds' | 'ledgerBounds'>,
  now: { readonly seconds: bigint; readonly ledger: number },
  margin: { readonly seconds: bigint; readonly ledgers: number } = { seconds: 30n, ledgers: 6 },
): void {
  const t = tx.timeBounds;
  if (t !== null) {
    // What the transaction can be built with: a JavaScript date, in seconds.
    if (t.minTime > SITE_TIME_LIMIT || t.maxTime > SITE_TIME_LIMIT) refuse('invalid-transaction', 'the transaction’s time bounds are out of range');
    if (t.maxTime !== 0n && t.maxTime < t.minTime) refuse('invalid-transaction', 'the transaction’s time bounds close before they open');
    if (t.maxTime !== 0n && t.maxTime < now.seconds + margin.seconds) refuse('expired', 'the transaction’s time bounds have passed or nearly');
    // A minute of clock difference is allowed.
    if (t.minTime > now.seconds + 60n) refuse('invalid-transaction', 'the transaction’s time bounds open in the future');
  }
  const l = tx.ledgerBounds;
  if (l !== null) {
    if (l.maxLedger !== 0 && l.maxLedger <= now.ledger + margin.ledgers) refuse('expired', 'the transaction’s ledger bounds have passed or nearly');
    if (l.minLedger > now.ledger + 1) refuse('invalid-transaction', 'the transaction’s ledger bounds open in the future');
  }
}

/**
 * The expiration ledger for the account's signature in a site's transaction:
 * `wanted`, or earlier when the site's upper ledger bound ends before. The
 * bound is exclusive (the transaction can be in ledger L only while
 * L < maxLedger) and the expiration inclusive (the signature can be used
 * while L <= expiration), so it is at most the ledger before the bound: the
 * authorisation can be used in no ledger the site's transaction could not
 * be in. Time bounds are left as they are.
 */
export function siteAuthorizationExpiry(tx: Pick<SiteTransaction, 'ledgerBounds'>, wanted: number): number {
  const max = tx.ledgerBounds?.maxLedger ?? 0;
  return max > 0 ? Math.min(wanted, max - 1) : wanted;
}

// ------------------------------------------------------------------ what may be called

/**
 * Contracts no call authorised through a site may touch: the account itself
 * (its batch, rules, signers, upgrades), every verifier and policy its rules
 * rely on, and the wallet's public contracts (deployer, recovery index, key
 * registry, verifiers).
 */
export function forbiddenContracts(cfg: ChainConfig, account: string, view: AccountView): Set<string> {
  const out = new Set<string>([account, cfg.contracts.deployer, cfg.contracts.recoveryIndex, cfg.contracts.mlDsaVerifier, cfg.contracts.p256Verifier]);
  if (cfg.contracts.mlDsaPasskeyVerifier) out.add(cfg.contracts.mlDsaPasskeyVerifier);
  if (cfg.contracts.keyRegistry) out.add(cfg.contracts.keyRegistry);
  for (const r of view.rules) {
    for (const s of r.rule.signers) if (s.type === 'External') out.add(s.verifier);
    for (const p of r.rule.policies) out.add(p);
  }
  return out;
}

/**
 * Checks every node of the given invocation trees, and the call itself:
 * each must be a contract function on a contract (`C…`) that is not
 * `forbidden`. Refuses with `forbidden-invocation`.
 */
export function checkInvocations(call: ContractCall | null, roots: readonly AuthorizedInvocation[], forbidden: ReadonlySet<string>): void {
  if (call !== null && forbidden.has(call.contract)) refuse('forbidden-invocation', 'the call is on the wallet or a contract it relies on');
  for (const root of roots) {
    for (const node of invocationsInPreOrder(root)) {
      const f = node.function;
      if (f.type !== 'contractFn') return refuse('forbidden-invocation', 'the authorisation includes creating a contract');
      if (f.contract.type !== 'contract') return refuse('forbidden-invocation', 'the authorisation includes a call on something that is not a contract');
      if (forbidden.has(scAddressToStrKey(f.contract))) return refuse('forbidden-invocation', 'the authorisation includes a call on the wallet or a contract it relies on');
    }
  }
}

/** The invocations of a tree after its root, in order: what the root call may make as the account. */
export function innerInvocations(root: AuthorizedInvocation): AuthorizedInvocation[] {
  return invocationsInPreOrder(root).slice(1);
}

// ------------------------------------------------------------------ signAuthEntry

/** The latest expiry a site may ask for in a preimage: about an hour from now. */
export const SITE_ENTRY_MAX_LEDGERS = 720;

/** What a site asks the account to authorise with `signAuthEntry`: a Soroban authorisation preimage, read. */
export interface SitePreimage {
  readonly nonce: bigint;
  readonly signatureExpirationLedger: number;
  readonly invocation: AuthorizedInvocation;
  /** The preimage names the address (`ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS`, for `ADDRESS_V2` credentials). */
  readonly withAddress: boolean;
  /** What the account's `__check_auth` receives: SHA-256 of the preimage's XDR. */
  readonly signaturePayload: Uint8Array;
}

const ENVELOPE_TYPE_SOROBAN_AUTHORIZATION = 9;
const ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS = 10;

/**
 * Reads the `HashIdPreimage` a site asks the account to sign (SEP-43's
 * `signAuthEntry` input), of the Soroban authorisation kinds only. Refuses:
 * anything else, a whole entry included (`invalid-xdr`); another network's
 * id (`network-mismatch`); with the address in it (`ADDRESS_V2`
 * credentials), another address than `account` (`address-mismatch`); an expiry past or nearly past
 * (`expired`) or later than `SITE_ENTRY_MAX_LEDGERS` from now
 * (`expiry-too-long`). The expiry is the site's; the wallet never sets one.
 */
export function readSitePreimage(
  text: unknown,
  params: { readonly networkPassphrase: string; readonly account: string; readonly latestLedger: number; readonly marginLedgers?: number },
): SitePreimage {
  const bytes = siteBytes(text);
  let read: { type: number; networkId: Uint8Array; nonce: bigint; expiry: number; address: ScAddress | null; invocation: AuthorizedInvocation };
  try {
    read = decodeXdr(bytes, (r) => {
      const type = r.u32();
      if (type !== ENVELOPE_TYPE_SOROBAN_AUTHORIZATION && type !== ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS) throw new XdrError('not a Soroban authorisation preimage');
      const networkId = r.fixed(32);
      const nonce = r.i64();
      const expiry = r.u32();
      const address = type === ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS ? readScAddress(r) : null;
      return { type, networkId, nonce, expiry, address, invocation: readInvocation(r) };
    });
  } catch {
    return refuse('invalid-xdr', 'not a HashIdPreimage of a Soroban authorisation');
  }
  // The model is lossless: anything that does not encode back to the same bytes is not taken.
  const again = encodeXdr((w) => {
    w.u32(read.type).fixed(read.networkId, 32).i64(read.nonce).u32(read.expiry);
    if (read.address !== null) writeScAddress(w, read.address);
    writeInvocation(w, read.invocation);
  });
  if (!equalBytes(again, bytes)) return refuse('invalid-xdr', 'the preimage does not encode back to its own bytes');
  // SHA-256 of those bytes.
  const payload = signaturePayload({
    networkId: read.networkId,
    nonce: read.nonce,
    signatureExpirationLedger: read.expiry,
    invocation: read.invocation,
    ...(read.address === null ? {} : { withAddress: read.address }),
  });
  if (!equalBytes(read.networkId, networkId(params.networkPassphrase))) return refuse('network-mismatch', 'the preimage is for another network');
  if (read.address !== null && scAddressToStrKey(read.address) !== params.account) return refuse('address-mismatch', 'the preimage is for another address');
  const margin = params.marginLedgers ?? 6;
  if (read.expiry <= params.latestLedger + margin) return refuse('expired', 'the authorisation has expired or nearly');
  if (read.expiry > params.latestLedger + SITE_ENTRY_MAX_LEDGERS) return refuse('expiry-too-long', 'the authorisation would stay valid too long');
  return { nonce: read.nonce, signatureExpirationLedger: read.expiry, invocation: read.invocation, withAddress: read.address !== null, signaturePayload: payload };
}

// ------------------------------------------------------------------ before it goes out

/**
 * Checks a transaction the wallet signed for a site against what the site
 * sent, before it is handed over or sent: the fee account as source,
 * one operation calling exactly the same host function, no memo, no entry
 * with source-account credentials, every entry for `account`, the time
 * bounds within the site's, the ledger bounds within the site's and no
 * authorisation usable past them (`siteAuthorizationExpiry`). Throws on any
 * difference (a wallet bug: nothing may go out).
 */
export function checkSignedSiteTransaction(record: TxRecord, sent: SiteTransaction, feeAccount: string, account: string): void {
  const tx = envelopeTx(xdr.TransactionEnvelope.fromXDR(record.envelope, 'base64'));
  if (tx === null) throw new Error('not a plain envelope');
  if (tx.sourceAccount.type !== KEY_TYPE_ED25519 || tx.sourceAccount.ed25519 === undefined || encodeAccountAddress(new Uint8Array(tx.sourceAccount.ed25519)) !== feeAccount) {
    throw new Error('the source is not the fee account');
  }
  if (tx.memo.type !== MEMO_NONE) throw new Error('a memo appeared');
  if (tx.operations.length !== 1) throw new Error('not one operation');
  const op = tx.operations[0] as WireOperation;
  if (op.sourceAccount !== null && op.sourceAccount !== undefined) throw new Error('the operation has a source');
  const invoke = op.body.invokeHostFunctionOp;
  if (op.body.type !== INVOKE_HOST_FUNCTION || invoke === undefined) throw new Error('not a contract call');
  const fn = xdr.HostFunction.fromXdrObject(invoke.hostFunction as Parameters<typeof xdr.HostFunction.fromXdrObject>[0]).toXDR();
  if (!equalBytes(fn, sent.hostFunction)) throw new Error('the call differs from the one asked for');
  for (const e of invoke.auth) {
    const c = decodeAuthEntry(xdr.SorobanAuthorizationEntry.fromXdrObject(e as Parameters<typeof xdr.SorobanAuthorizationEntry.fromXdrObject>[0]).toXDR()).credentials;
    if (c.type === 'sourceAccount') throw new Error('an entry with source-account credentials');
    if (scAddressToStrKey(c.address) !== account) throw new Error('an entry for another address');
  }
  const bounds = preconditions(tx.cond, 'invalid-transaction');
  const t = bounds.timeBounds ?? { minTime: 0n, maxTime: 0n };
  if (sent.timeBounds !== null) {
    if (t.minTime < sent.timeBounds.minTime) throw new Error('the time bounds open earlier');
    if (sent.timeBounds.maxTime !== 0n && (t.maxTime === 0n || t.maxTime > sent.timeBounds.maxTime)) throw new Error('the time bounds close later');
  }
  const l = bounds.ledgerBounds;
  if (l === null || l.maxLedger === 0) throw new Error('no last ledger');
  if (sent.ledgerBounds !== null) {
    if (l.minLedger < sent.ledgerBounds.minLedger) throw new Error('the ledger bounds open earlier');
    if (sent.ledgerBounds.maxLedger !== 0 && l.maxLedger > sent.ledgerBounds.maxLedger) throw new Error('the ledger bounds close later');
  }
  for (const a of recordAuthorizations(record)) {
    if (a.expirationLedger !== siteAuthorizationExpiry(sent, a.expirationLedger)) throw new Error('the authorisation outlives the ledger bounds');
  }
}

/**
 * What a site is handed, for a `submitOperations` request, before each
 * envelope goes out: where to find the outcome, never the envelope itself.
 * `hashes`: every hash that may be the one applied, this envelope's first;
 * the envelope can be in ledger L only while `firstLedger <= L < maxLedger`.
 * `authorization`: the account's signed authorisation in it, absent for a
 * call that needs only the fee.
 */
export interface OperationsHandOver {
  readonly txHash: string;
  readonly hashes: readonly string[];
  readonly firstLedger: number;
  readonly maxLedger: number;
  readonly authorization?: {
    /** Base64 `LedgerKey` of its nonce entry, written on the ledger when it is used. */
    readonly nonceKey: string;
    /** It can be used in ledger L only while L <= expirationLedger. */
    readonly expirationLedger: number;
    /** Read at a ledger no later than this, an absent nonce entry proves the authorisation was never used. */
    readonly conclusiveUntilLedger: number;
  };
}

/**
 * The hand-over for a record the wallet signed for a site's
 * `submitOperations`. When the record carries the account's authorisation,
 * `nonce` is needed: `signedAt`, the latest ledger the wallet knew when it
 * had the signature made (the ledger its expiration is counted from), and
 * `nonceLedgers`, the network's minimum lifetime of a temporary entry
 * (`readMinTemporaryTtl`). No use of the authorisation can be in a ledger
 * before `signedAt`, and a used nonce entry stays at least `nonceLedgers`
 * from the ledger it was written in; so read up to `signedAt +
 * nonceLedgers - 1`, an absent entry means it was never used. Neither depends
 * on the envelope: every rebuild of one request hands over the same
 * authorisation. One for another address, or more than one, is a wallet bug
 * (`checkSignedSiteTransaction` refuses them): it throws.
 */
export function operationsHandOver(record: TxRecord, account: string, nonce: { readonly signedAt: number; readonly nonceLedgers: number } | null): OperationsHandOver {
  const all = recordAuthorizations(record);
  if (all.some((a) => a.account !== account) || all.length > 1) throw new Error('not the account’s one authorisation');
  const signed = all[0];
  const base = { txHash: record.hash, hashes: [record.hash, ...(record.supersedes ?? [])], firstLedger: record.firstLedger ?? 1, maxLedger: record.maxLedger };
  if (signed === undefined) return base;
  if (nonce === null) throw new Error('when the authorisation was signed, or how long a nonce entry stays, is not known');
  return {
    ...base,
    authorization: { nonceKey: nonceLedgerKey(signed.account, signed.nonce), expirationLedger: signed.expirationLedger, conclusiveUntilLedger: nonce.signedAt + nonce.nonceLedgers - 1 },
  };
}

// ------------------------------------------------------------------ what a site sends, for tests and tools

/** The operation a site hands over with `submitOperations`: one contract call, no source of its own. Base64 `Operation`. */
export function buildSiteOperation(params: { readonly call: ContractCall; readonly auth?: readonly AuthEntry[] }): string {
  return siteOperation(params).toXDR('base64');
}

function siteOperation(params: { readonly call: ContractCall; readonly auth?: readonly AuthEntry[] }): xdr.Operation {
  return Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({ contractAddress: Address.fromString(params.call.contract).toScAddress(), functionName: params.call.fn, args: params.call.args.map(toSdkScVal) }),
    ),
    auth: (params.auth ?? []).map((a) => xdr.SorobanAuthorizationEntry.fromXDR(encodeAuthEntry(a))),
  });
}

/** The `HashIdPreimage` an entry with address credentials is signed over (SEP-43's `signAuthEntry` input), base64. */
export function sitePreimageOf(networkPassphrase: string, entry: AuthEntry): string {
  const c = entry.credentials;
  if (c.type === 'sourceAccount') throw new Error('source-account credentials have no preimage');
  return base64Encode(
    encodeXdr((w) => {
      w.u32(c.type === 'addressV2' ? ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS : ENVELOPE_TYPE_SOROBAN_AUTHORIZATION)
        .fixed(networkId(networkPassphrase), 32)
        .i64(c.nonce)
        .u32(c.signatureExpirationLedger);
      if (c.type === 'addressV2') writeScAddress(w, c.address);
      writeInvocation(w, entry.rootInvocation);
    }),
  );
}
