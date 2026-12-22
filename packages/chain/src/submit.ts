/**
 * Submitting a stored transaction record and learning its outcome.
 *
 * Safe to repeat: a record is first looked up by hash, and the same envelope
 * submitted twice is the same transaction.
 *
 * - Sequence number taken (`txBadSeq`): only a contract call carrying the
 *   account's signed authorisation is rebuilt with the next number, since
 *   that authorisation's nonce lets it take effect once at most. Anything
 *   else (classic transactions, calls paid and authorised by the fee
 *   account alone) might be applied already, by this very envelope not yet
 *   visible: it is never rebuilt; the answer is `no-answer`, and
 *   `checkRecord` settles it once its last ledger has passed.
 * - Fee too low (`txInsufficientFee`): rebuilt with the same sequence number
 *   and a higher inclusion fee, under the record's fee limit; at most one of
 *   the two envelopes can be applied, and both hashes are looked up.
 * - Network trouble while waiting is retried until the deadline.
 * - `expired` only when the envelope cannot be applied any more and the RPC
 *   still keeps every ledger it could have been applied in.
 */
import { type ScVal, decodeAuthEntry, scAddressToStrKey } from '@manatee/core';
import { xdr } from '@stellar/stellar-sdk/base';
import { nonceState } from './read.ts';
import type { ChainConfig } from './config.ts';
import { NetworkError, type GetTransactionResult } from './rpc.ts';
import { fromSdkScVal } from './sdk.ts';
import { maximumInclusionFee, inclusionFee } from './fees.ts';
import { type FeePayer, type TxRecord, nextSequence, rebuildRecord } from './tx.ts';

export type Outcome =
  | {
      readonly status: 'confirmed';
      readonly hash: string;
      readonly ledger: number;
      /** Stroops actually charged. */
      readonly feeCharged: bigint;
      /** The contract function's return value, for a contract call. */
      readonly returnValue: ScVal | null;
    }
  | {
      readonly status: 'failed';
      readonly hash: string;
      /** The ledger it failed in, or null if it was refused before reaching a ledger. */
      readonly ledger: number | null;
      /** Result code names, outermost first, such as `txFailed`, `opInner`, `invokeHostFunctionTrapped`. */
      readonly codes: readonly string[];
      readonly feeCharged: bigint | null;
      /** Base64 diagnostic events, when the network gave any. */
      readonly events: readonly string[];
    }
  /** The envelope can no longer be applied and is not on the ledger (the RPC keeps every ledger it could have been in). */
  | { readonly status: 'expired'; readonly hash: string }
  /** No conclusive answer (network trouble, or still pending after the wait). Check again later. */
  | { readonly status: 'no-answer'; readonly hash: string; readonly error: string };

/** Names along the `type` chain of an SDK XDR union, for a readable failure reason. */
function codeNames(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || value === null || typeof value !== 'object') return out;
  const v = value as Record<string, unknown>;
  if (typeof v['type'] === 'string') out.push(v['type']);
  for (const key of Object.keys(v)) {
    if (key === 'type') continue;
    const child = v[key];
    if (Array.isArray(child)) child.forEach((c) => codeNames(c, out, depth + 1));
    else if (child !== null && typeof child === 'object' && !(child instanceof Uint8Array)) codeNames(child, out, depth + 1);
  }
  return out;
}

function resultCodes(resultXdr: string): { codes: string[]; feeCharged: bigint } {
  const r = xdr.TransactionResult.fromXDR(resultXdr, 'base64');
  return { codes: codeNames(r.result), feeCharged: r.feeCharged };
}

function returnValueOf(metaXdr: string | undefined): ScVal | null {
  if (metaXdr === undefined) return null;
  const m = xdr.TransactionMeta.fromXDR(metaXdr, 'base64');
  const wire = m.toXdrObject();
  let rv: xdr.ScVal | null = null;
  if (wire.v === 4 && m.type === 'v4') rv = m.v4.sorobanMeta?.returnValue ?? null;
  else if (wire.v === 3 && m.type === 'v3') rv = m.v3.sorobanMeta?.returnValue ?? null;
  return rv === null ? null : fromSdkScVal(rv);
}

function fromGetTransaction(hash: string, r: GetTransactionResult): Outcome | null {
  if (r.status === 'SUCCESS') {
    return {
      status: 'confirmed',
      hash,
      ledger: r.ledger ?? 0,
      feeCharged: r.resultXdr ? resultCodes(r.resultXdr).feeCharged : 0n,
      returnValue: returnValueOf(r.resultMetaXdr),
    };
  }
  if (r.status === 'FAILED') {
    const res = r.resultXdr ? resultCodes(r.resultXdr) : { codes: [], feeCharged: null };
    return {
      status: 'failed',
      hash,
      ledger: r.ledger ?? null,
      codes: res.codes,
      feeCharged: res.feeCharged,
      events: r.diagnosticEventsXdr ?? [],
    };
  }
  return null;
}

/**
 * Records from before `firstLedger` was kept were valid for at most 720
 * ledgers; looking back this far covers them.
 */
const LEGACY_WINDOW = 1000;

/**
 * Looks a record up by all its hashes (the envelope and every one it
 * replaced): its final outcome, `expired`, `no-answer` when the RPC no longer
 * keeps the ledgers it could have been applied in, or `pending` (not seen
 * yet, still valid).
 *
 * A confirmed envelope wins over a failed one. When one failed but an
 * earlier envelope of a call the account authorised is not seen, it stays
 * `pending` while the bounds allow: that envelope may have been applied (and
 * used the nonce the failed one then lacked) without the RPC showing it yet.
 */
export async function checkRecord(cfg: ChainConfig, record: TxRecord): Promise<Outcome | { readonly status: 'pending'; readonly hash: string }> {
  const hashes = [record.hash, ...(record.supersedes ?? [])];
  const answers: { hash: string; r: GetTransactionResult; outcome: Outcome | null }[] = [];
  for (const hash of hashes) {
    const r = await cfg.rpc.getTransaction(hash);
    const outcome = fromGetTransaction(hash, r);
    if (outcome?.status === 'confirmed') return outcome;
    answers.push({ hash, r, outcome });
  }
  // The most cautious view across the answers: the earliest latest ledger, the latest oldest one.
  const latest = Math.min(...answers.map((a) => a.r.latestLedger));
  const oldest = Math.max(...answers.map((a) => a.r.oldestLedger));
  // Ledger bounds: it can be in ledger L only while L < maxLedger; the next ledger is latestLedger + 1.
  const open = latest + 1 < record.maxLedger;
  const failed = answers.find((a) => a.outcome !== null)?.outcome ?? null;
  const first = record.firstLedger ?? Math.max(1, record.maxLedger - LEGACY_WINDOW);
  if (failed !== null) {
    // Without an account authorisation the envelopes share a sequence number: one failed rules out the others.
    const unseen = answers.some((a) => a.outcome === null);
    if (!unseen || record.authExpirationLedger === null) return failed;
    if (open) return { status: 'pending', hash: record.hash };
    // Unseen means not applied only while the RPC keeps every ledger it could have been applied in.
    if (oldest > first) {
      return { status: 'no-answer', hash: record.hash, error: `an earlier envelope is not seen, and the RPC no longer keeps ledger ${first}, where it could be` };
    }
    return failed;
  }
  if (open) return { status: 'pending', hash: record.hash };
  if (oldest > first) {
    return { status: 'no-answer', hash: record.hash, error: `the RPC no longer keeps ledger ${first}, where the transaction could be` };
  }
  return { status: 'expired', hash: record.hash };
}

/** An account authorisation a record's envelope carries (address credentials): whose, which nonce, until when. */
export interface RecordAuthorization {
  readonly account: string;
  readonly nonce: bigint;
  /** It can be used in ledger L only while L <= expirationLedger. */
  readonly expirationLedger: number;
}

/** The account authorisations a record's envelope carries, in order. */
export function recordAuthorizations(record: TxRecord): RecordAuthorization[] {
  const out: RecordAuthorization[] = [];
  for (const op of record.operations) {
    const o = xdr.Operation.fromXDR(op, 'base64').toXdrObject() as unknown as { body: { type: number; invokeHostFunctionOp?: { auth: unknown[] } } };
    for (const a of o.body.invokeHostFunctionOp?.auth ?? []) {
      const bytes = xdr.SorobanAuthorizationEntry.fromXdrObject(a as Parameters<typeof xdr.SorobanAuthorizationEntry.fromXdrObject>[0]).toXDR();
      const c = decodeAuthEntry(bytes as unknown as Uint8Array).credentials;
      if (c.type !== 'sourceAccount') out.push({ account: scAddressToStrKey(c.address), nonce: c.nonce, expirationLedger: c.signatureExpirationLedger });
    }
  }
  return out;
}

export interface SubmitOptions {
  /** Needed to rebuild the envelope (a taken sequence number, a fee too low). Without a payer that signs, no rebuild. */
  readonly feePayer?: FeePayer;
  /** Called with a rebuilt record before it is submitted. Store it, replacing the old one. */
  readonly onRecord?: (record: TxRecord) => void | Promise<void>;
  /** Default 1 s. */
  readonly pollIntervalMs?: number;
  /** Default 60 s. */
  readonly maxWaitMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** How often a pending envelope is sent again (it may have left the queue): every this many polls. */
const RESEND_EVERY = 10;

/**
 * Submits a stored record (or finds it already applied) and waits for the
 * outcome. Returns the record that was last submitted, which differs from the
 * given one only after a rebuild.
 */
export async function submitRecord(
  cfg: ChainConfig,
  record: TxRecord,
  options: SubmitOptions = {},
): Promise<{ readonly outcome: Outcome; readonly record: TxRecord }> {
  const poll = options.pollIntervalMs ?? 1000;
  const deadline = Date.now() + (options.maxWaitMs ?? 60_000);
  const payer = options.feePayer?.sign !== undefined ? options.feePayer : undefined;
  // The account's signed authorisation (address credentials) can be used once: rebuilding cannot apply it twice.
  const nonceProtected = record.authExpirationLedger !== null;
  let current = record;
  let lastError = 'no answer yet';
  let rebuilds = 0;
  let feeRaises = 0;
  let taken = false;
  const done = (outcome: Outcome) => ({ outcome, record: current });

  while (Date.now() < deadline) {
    try {
      const seen = await checkRecord(cfg, current);
      if (seen.status !== 'pending') return done(seen);
      if (taken) {
        await sleep(poll);
        continue;
      }

      const sent = await cfg.rpc.sendTransaction(current.envelope);
      if (sent.status === 'ERROR') {
        const res = sent.errorResultXdr ? resultCodes(sent.errorResultXdr) : { codes: ['unknown'], feeCharged: null };
        const code = res.codes[0];
        if (code === 'txBadSeq') {
          if (payer === undefined || !nonceProtected || rebuilds >= 5) {
            // Another device can take the Relay account's sequence just before
            // the second payment is submitted. The payment itself may also
            // have landed before the RPC shows it. Signing with a new sequence
            // could pay twice, so watch the original until it lands or expires.
            taken = true;
            lastError = 'txBadSeq: the sequence number was used, perhaps by this transaction';
            continue;
          }
          await sleep(poll);
          const again = await checkRecord(cfg, current);
          if (again.status !== 'pending') return done(again);
          // An authorisation already used means one of this record's envelopes was applied: wait for the RPC to show it.
          const used = await Promise.all(recordAuthorizations(current).map((a) => nonceState(cfg, a)));
          if (used.length === 0 || used.includes('used')) {
            taken = true;
            lastError = 'txBadSeq: the authorisation was used, by this transaction not shown yet';
            continue;
          }
          const next = await nextSequence(cfg, current.source);
          if (next <= BigInt(current.sequence)) continue; // the RPC has not caught up yet
          rebuilds++;
          current = await rebuildRecord(cfg, current, next, payer);
          await options.onRecord?.(current);
          continue;
        }
        if (code === 'txInsufficientFee' && payer !== undefined && feeRaises < 3) {
          const operations = current.operations.length;
          const was = BigInt(current.inclusionFee);
          const offered = await inclusionFee(cfg, { soroban: current.sorobanData !== null, operations, fresh: true });
          const most = maximumInclusionFee(cfg, operations);
          const raised = [offered, was * 2n].reduce((a, b) => (a > b ? a : b));
          const fee = raised > most ? most : raised;
          if (fee > was) {
            feeRaises++;
            current = await rebuildRecord(cfg, current, BigInt(current.sequence), payer, { inclusionFee: fee });
            await options.onRecord?.(current);
            continue;
          }
        }
        return done({ status: 'failed', hash: current.hash, ledger: null, codes: res.codes, feeCharged: null, events: sent.diagnosticEventsXdr ?? [] });
      }
      if (sent.status === 'TRY_AGAIN_LATER') {
        await sleep(poll);
        continue;
      }
      // PENDING or DUPLICATE (or a status this code does not know, which is no refusal): wait for it;
      // send it again now and then, in case it left the queue.
      for (let i = 0; i < RESEND_EVERY && Date.now() < deadline; i++) {
        await sleep(poll);
        const s = await checkRecord(cfg, current);
        if (s.status !== 'pending') return done(s);
      }
    } catch (e) {
      if (!(e instanceof NetworkError)) throw e;
      lastError = e.message;
      await sleep(poll);
    }
  }
  return done({ status: 'no-answer', hash: current.hash, error: lastError });
}

/** What `sendRecord` ends with: the network took the envelope, refused it, or did not answer clearly. */
export type SendOutcome =
  /** `PENDING` or `DUPLICATE`: the network has it. Whether it succeeds is learnt from its hash. */
  | { readonly status: 'accepted'; readonly record: TxRecord }
  /** Refused: never applied. `codes` are the result codes, outermost first. */
  | { readonly status: 'refused'; readonly record: TxRecord; readonly codes: readonly string[] }
  /** No clear answer before the deadline: it may or may not have been taken. */
  | { readonly status: 'no-answer'; readonly record: TxRecord; readonly error: string };

/**
 * Sends a record built a moment ago and never sent before, and returns as
 * soon as the network takes it, without waiting for a ledger. A taken
 * sequence number (`txBadSeq`) or a fee too low (`txInsufficientFee`) is
 * rebuilt and sent again, `onRecord` being called with each new record
 * before it is sent, but only while no earlier envelope of the record can
 * have been taken: after a send without a clear answer (no answer, or a
 * status this code does not know), any refusal ends it as `no-answer`. A
 * rebuild keeps the operations, so a signed authorisation inside them still
 * takes effect once at most.
 */
export async function sendRecord(
  cfg: ChainConfig,
  record: TxRecord,
  options: { readonly feePayer: FeePayer; readonly onRecord?: (record: TxRecord) => void | Promise<void>; readonly pollIntervalMs?: number; readonly maxWaitMs?: number },
): Promise<SendOutcome> {
  const poll = options.pollIntervalMs ?? 1000;
  const deadline = Date.now() + (options.maxWaitMs ?? 30_000);
  let current = record;
  let unclear: string | null = null;
  let rebuilds = 0;
  let feeRaises = 0;
  while (Date.now() < deadline) {
    let sent: Awaited<ReturnType<ChainConfig['rpc']['sendTransaction']>>;
    try {
      sent = await cfg.rpc.sendTransaction(current.envelope);
    } catch (e) {
      if (!(e instanceof NetworkError)) throw e;
      unclear = e.message;
      await sleep(poll);
      continue;
    }
    if (sent.status === 'PENDING' || sent.status === 'DUPLICATE') return { status: 'accepted', record: current };
    if (sent.status === 'TRY_AGAIN_LATER') {
      await sleep(poll);
      continue;
    }
    // A status this code does not know is not a refusal: the network may have taken it, as after no answer.
    if (sent.status !== 'ERROR') {
      unclear = `sendTransaction answered ${JSON.stringify(String(sent.status)).slice(0, 40)}`;
      await sleep(poll);
      continue;
    }
    const codes = sent.errorResultXdr ? resultCodes(sent.errorResultXdr).codes : ['unknown'];
    const code = codes[0];
    // After a send without a clear answer, that envelope may have been applied: no refusal is final.
    if (unclear !== null) {
      return { status: 'no-answer', record: current, error: `${code ?? 'refused'} after a send without a clear answer (${unclear})` };
    }
    if (code === 'txBadSeq' && rebuilds < 3) {
      const next = await nextSequence(cfg, current.source);
      if (next <= BigInt(current.sequence)) {
        await sleep(poll);
        continue;
      }
      rebuilds++;
      current = await rebuildRecord(cfg, current, next, options.feePayer);
      await options.onRecord?.(current);
      continue;
    }
    if (code === 'txInsufficientFee' && feeRaises < 3) {
      const operations = current.operations.length;
      const was = BigInt(current.inclusionFee);
      const offered = await inclusionFee(cfg, { soroban: current.sorobanData !== null, operations, fresh: true });
      const most = maximumInclusionFee(cfg, operations);
      const raised = offered > was * 2n ? offered : was * 2n;
      const fee = raised > most ? most : raised;
      if (fee > was) {
        feeRaises++;
        current = await rebuildRecord(cfg, current, BigInt(current.sequence), options.feePayer, { inclusionFee: fee });
        await options.onRecord?.(current);
        continue;
      }
    }
    return { status: 'refused', record: current, codes };
  }
  return { status: 'no-answer', record: current, error: unclear ?? 'the network asked to try again later until the deadline' };
}
