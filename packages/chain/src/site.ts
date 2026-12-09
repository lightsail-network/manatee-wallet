/**
 * Requests from a site, through the wallet's authorisation page: the
 * transaction a site asks the wallet to sign and pay for, the authorisation
 * preimage it asks the account to sign, and the checks both pass before
 * anything is shown to the person.
 *
 * A transaction a site asks for must have the wallet's fee account as its
 * source; it may be bare or fully prepared. The call, the operation count,
 * the source and the memo are never changed. This wallet keeps of it only
 * the contract call, the time bounds and the ledger bounds (which it may
 * only narrow): it records the authorisation again and sets the sequence
 * number, the fee and the resources itself, whatever the site filled in.
 * Nothing the fee account signs may authorise anything: no source-account
 * credentials, no operation but the one contract call. No call in what the
 * wallet authorises may touch the account itself, the contracts its rules
 * rely on, or the wallet's own public contracts.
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
import { Account, Address, Operation, TransactionBuilder, xdr } from '@stellar/stellar-sdk/base';
import { toSdkScVal } from './sdk.ts';
import type { ChainConfig } from './config.ts';
import type { ContractCall } from './invoke.ts';
import type { TxRecord } from './tx.ts';

/** Why a site's request is refused: stable tokens, as the popup protocol's `reason`. */
export type SiteRefusal =
  | 'invalid-xdr'
  | 'invalid-transaction'
  | 'unsupported-source'
  | 'foreign-authorization'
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

/** What this wallet keeps of a site's transaction. */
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
  operations: { sourceAccount: unknown; body: { type: number; invokeHostFunctionOp?: { hostFunction: WireHostFunction; auth: unknown[] } } }[];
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

function envelopeTx(env: xdr.TransactionEnvelope): { tx: WireTx; signatures: number } | null {
  const wire = env.toXdrObject() as { type: number; v1?: { tx: unknown; signatures: unknown[] } };
  if (wire.type !== ENVELOPE_TYPE_TX || wire.v1 === undefined) return null;
  return { tx: wire.v1.tx as WireTx, signatures: wire.v1.signatures.length };
}

/**
 * Reads a transaction a site asks the wallet to sign with its fee account as
 * the source. Refuses (`SiteRequestError`): XDR that does not parse
 * (`invalid-xdr`); a source other than `feeAccount` (`unsupported-source`);
 * anything but a plain unsigned envelope with exactly one operation, an
 * `InvokeHostFunction` calling a contract with no source of its own, no memo,
 * and no preconditions but time and ledger bounds (`invalid-transaction`); an
 * entry already signed by any address (`foreign-authorization`); credentials
 * with delegates (`unsupported-option`). The sequence number, fee,
 * resources and unsigned entries the site filled in are ignored.
 */
export function readSiteTransaction(envelope: unknown, feeAccount: string): SiteTransaction {
  const bytes = siteBytes(envelope);
  let read: ReturnType<typeof envelopeTx>;
  try {
    read = envelopeTx(xdr.TransactionEnvelope.fromXDR(bytes));
  } catch {
    return refuse('invalid-xdr', 'not a TransactionEnvelope');
  }
  if (read === null) return refuse('invalid-transaction', 'only a plain transaction envelope is taken (no fee bump, no v0)');
  const { tx, signatures } = read;

  if (tx.sourceAccount.type !== KEY_TYPE_ED25519 || tx.sourceAccount.ed25519 === undefined) return refuse('invalid-transaction', 'the source must not be a muxed account');
  if (encodeAccountAddress(new Uint8Array(tx.sourceAccount.ed25519)) !== feeAccount) return refuse('unsupported-source', 'the source is not the wallet’s fee account');

  if (signatures !== 0) return refuse('invalid-transaction', 'the envelope is already signed');
  if (tx.memo.type !== MEMO_NONE) return refuse('invalid-transaction', 'a memo is not taken');

  const bounds = preconditions(tx.cond);

  if (tx.operations.length !== 1) return refuse('invalid-transaction', 'exactly one operation is taken');
  const op = tx.operations[0] as WireTx['operations'][number];
  if (op.sourceAccount !== null && op.sourceAccount !== undefined) return refuse('invalid-transaction', 'the operation must not have a source of its own');
  const invoke = op.body.invokeHostFunctionOp;
  if (op.body.type !== INVOKE_HOST_FUNCTION || invoke === undefined) return refuse('invalid-transaction', 'only a contract call is taken');
  const fn = invoke.hostFunction;
  const args = fn.invokeContract;
  if (fn.type !== HOST_FUNCTION_INVOKE_CONTRACT || args === undefined) return refuse('invalid-transaction', 'only a call to a contract is taken');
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
    const c = decoded.credentials;
    if (c.type !== 'sourceAccount' && c.signature.type !== 'void') return refuse('foreign-authorization', 'the transaction carries an authorisation already signed');
  }

  let callArgs: ScVal[];
  let hostFunction: Uint8Array;
  try {
    callArgs = args.args.map((a) => decodeScVal(xdr.ScVal.fromXdrObject(a as Parameters<typeof xdr.ScVal.fromXdrObject>[0]).toXDR()));
    hostFunction = xdr.HostFunction.fromXdrObject(fn as Parameters<typeof xdr.HostFunction.fromXdrObject>[0]).toXDR();
  } catch {
    return refuse('invalid-xdr', 'the call’s arguments cannot be read');
  }
  return {
    call: { contract, fn: fnName, args: callArgs },
    hostFunction,
    timeBounds: bounds.timeBounds,
    ledgerBounds: bounds.ledgerBounds,
  };
}

function preconditions(cond: WireCond): Pick<SiteTransaction, 'timeBounds' | 'ledgerBounds'> {
  const time = (t: { minTime: bigint; maxTime: bigint }) => ({ minTime: BigInt(t.minTime), maxTime: BigInt(t.maxTime) });
  switch (cond.type) {
    case 0:
      return { timeBounds: null, ledgerBounds: null };
    case 1:
      return { timeBounds: time(cond.timeBounds), ledgerBounds: null };
    case 2: {
      const v2 = cond.v2;
      if (v2.minSeqNum !== null && v2.minSeqNum !== undefined) return refuse('invalid-transaction', 'minSeqNum is not taken');
      if (BigInt(v2.minSeqAge) !== 0n || v2.minSeqLedgerGap !== 0) return refuse('invalid-transaction', 'minSeqAge and minSeqLedgerGap are not taken');
      if (v2.extraSigners.length !== 0) return refuse('invalid-transaction', 'extra signers are not taken');
      return {
        timeBounds: v2.timeBounds === null ? null : time(v2.timeBounds),
        ledgerBounds: v2.ledgerBounds === null ? null : { minLedger: v2.ledgerBounds.minLedger, maxLedger: v2.ledgerBounds.maxLedger },
      };
    }
    default:
      return refuse('invalid-transaction', 'unknown preconditions');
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

// ------------------------------------------------------------------ before it goes back

/**
 * Checks a transaction the wallet signed for a site against what the site
 * sent, before it is handed back or submitted: the fee account as source,
 * one operation calling exactly the same host function, no memo, no entry
 * with source-account credentials, every entry for `account`, the time
 * bounds within the site's, the ledger bounds within the site's. Throws on
 * any difference (a wallet bug: nothing may go out).
 */
export function checkSignedSiteTransaction(record: TxRecord, sent: SiteTransaction, feeAccount: string, account: string): void {
  const read = envelopeTx(xdr.TransactionEnvelope.fromXDR(record.envelope, 'base64'));
  if (read === null) throw new Error('not a plain envelope');
  const { tx } = read;
  if (tx.sourceAccount.type !== KEY_TYPE_ED25519 || tx.sourceAccount.ed25519 === undefined || encodeAccountAddress(new Uint8Array(tx.sourceAccount.ed25519)) !== feeAccount) {
    throw new Error('the source is not the fee account');
  }
  if (tx.memo.type !== MEMO_NONE) throw new Error('a memo appeared');
  if (tx.operations.length !== 1) throw new Error('not one operation');
  const op = tx.operations[0] as WireTx['operations'][number];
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
  const bounds = preconditions(tx.cond);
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
}

// ------------------------------------------------------------------ what a site sends, for tests and tools

/**
 * A transaction as a site may send it to a wallet that lends its source: the
 * fee account as source, one contract call, sequence number 0 and nothing
 * simulated unless given. Unsigned, base64.
 */
export function buildSiteTransaction(
  networkPassphrase: string,
  params: { readonly source: string; readonly call: ContractCall; readonly sequence?: bigint; readonly timeoutSeconds?: number; readonly auth?: readonly AuthEntry[] },
): string {
  const op = Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({ contractAddress: Address.fromString(params.call.contract).toScAddress(), functionName: params.call.fn, args: params.call.args.map(toSdkScVal) }),
    ),
    auth: (params.auth ?? []).map((a) => xdr.SorobanAuthorizationEntry.fromXDR(encodeAuthEntry(a))),
  });
  return new TransactionBuilder(new Account(params.source, ((params.sequence ?? 1n) - 1n).toString()), { fee: '100', networkPassphrase })
    .addOperation(op)
    .setTimeout(params.timeoutSeconds ?? 0)
    .build()
    .toXDR();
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
