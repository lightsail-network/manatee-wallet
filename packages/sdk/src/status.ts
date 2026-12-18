// The outcome of a submitOperations record, learnt from the RPC over plain
// fetch (JSON-RPC 2.0). `failed` tells the site it is safe to try again, so it
// is given only when every way the operations could take effect is ruled
// out; when that cannot be told, the answer is `pending` or the error
// `outcome-unknown`.
//
// A request can take effect in two ways, and each is judged on its own
// evidence, at the latest ledger of its own answers:
//
// 1. Through one of the wallet's envelopes (every record), from
//    getTransaction for each hash, as checkRecord in the wallet
//    (packages/chain/src/submit.ts) decides: success (with the hash);
//    possible (one can still be applied); ruled out (with the hash of one
//    that failed on the ledger, when there is one); lost (the RPC no longer
//    keeps the ledgers it could be in).
// 2. Through the account's authorization being used in some other
//    transaction (only a record with one): anyone who has it can use it until
//    it expires, and a transaction that fails on the ledger does not use it
//    up. From getLedgerEntries with the nonce key: the entry is there,
//    success; not there and it can still be used, possible; not there,
//    expired, and read while an absent entry still proves it was never used
//    (up to `conclusiveUntilLedger`), ruled out; read later, lost.
//
// Together: any success is `success` (the envelope's first: its hash is
// certain); otherwise any possible is `pending`; otherwise any lost is
// `outcome-unknown`; otherwise `failed`, with the failed envelope's hash when
// there is one. A call can succeed without using an authorization it carries,
// so neither kind of evidence is enough alone.

import { errors } from './errors.js';
import { authorizationPattern, isHash, isLedger, isRecord, RPC_TIMEOUT_MS, TRANSACTIONS_PAGE, TRANSACTIONS_PAGES } from './protocol.js';
import type { Authorization, OperationsRecord } from './storage.js';
import type { Answer, OperationsStatus } from './types.js';

interface TransactionAnswer {
  status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND';
  latestLedger: number;
  oldestLedger: number;
}

class Unreachable extends Error {}
class Aborted extends Error {}

let nextId = 1;

const unreadable = () => new Unreachable('The RPC sent an answer the SDK cannot read.');

/** One JSON-RPC call: its `result`. Throws Unreachable for anything but a result, Aborted when the signal fires. */
async function call(rpcUrl: string, method: string, params: Record<string, unknown>, signal: AbortSignal | undefined): Promise<Record<string, unknown>> {
  if (signal?.aborted) throw new Aborted();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  let body: unknown;
  try {
    const response = await globalThis.fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
      signal: controller.signal,
    });
    body = JSON.parse(await response.text());
  } catch {
    if (signal?.aborted) throw new Aborted();
    throw new Unreachable(controller.signal.aborted ? `The RPC did not answer within ${RPC_TIMEOUT_MS / 1000} seconds.` : 'The RPC could not be reached.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  const result = isRecord(body) ? body.result : undefined;
  if (!isRecord(result)) throw unreadable();
  return result;
}

/** The ledgers an answer was given at: both above zero, the oldest no later than the latest. */
function ledgersOf(r: Record<string, unknown>): { latestLedger: number; oldestLedger: number } {
  const { latestLedger, oldestLedger } = r;
  if (!isLedger(latestLedger) || !isLedger(oldestLedger) || oldestLedger > latestLedger) throw unreadable();
  return { latestLedger, oldestLedger };
}

async function getTransaction(rpcUrl: string, hash: string, signal: AbortSignal | undefined): Promise<TransactionAnswer> {
  const r = await call(rpcUrl, 'getTransaction', { hash }, signal);
  if (r.status !== 'SUCCESS' && r.status !== 'FAILED' && r.status !== 'NOT_FOUND') throw unreadable();
  return { status: r.status, ...ledgersOf(r) };
}

/** The nonce entry: whether it is there, the ledger it was last written in (null when not given), and the RPC's latest ledger. */
async function getNonce(rpcUrl: string, nonceKey: string, signal: AbortSignal | undefined): Promise<{ latestLedger: number; entry: { lastModified: number | null } | null }> {
  const r = await call(rpcUrl, 'getLedgerEntries', { keys: [nonceKey] }, signal);
  if (!isLedger(r.latestLedger)) throw unreadable();
  const { entries } = r;
  if (entries === undefined || entries === null) return { latestLedger: r.latestLedger, entry: null };
  if (!Array.isArray(entries) || !entries.every(isRecord)) throw unreadable();
  const entry = entries[0];
  if (!entry) return { latestLedger: r.latestLedger, entry: null };
  return { latestLedger: r.latestLedger, entry: { lastModified: isLedger(entry.lastModifiedLedgerSeq) ? entry.lastModifiedLedgerSeq : null } };
}

/** Whether base64 `xdr`, decoded, holds `needle` (bytes as a binary string). No XDR is parsed. */
function carries(xdr: unknown, needle: string): boolean {
  if (typeof xdr !== 'string') return false;
  try {
    return globalThis.atob(xdr).includes(needle);
  } catch {
    return false;
  }
}

/**
 * The transaction of `ledger` that succeeded and carries the authorization
 * (its bytes, `needle`), from getTransactions: pages by cursor, stopping at
 * the first transaction of a later ledger. Undefined when it is not found.
 */
async function findTransaction(rpcUrl: string, ledger: number, needle: string, signal: AbortSignal | undefined): Promise<string | undefined> {
  let params: Record<string, unknown> = { startLedger: ledger, pagination: { limit: TRANSACTIONS_PAGE } };
  for (let page = 0; page < TRANSACTIONS_PAGES; page++) {
    const r = await call(rpcUrl, 'getTransactions', params, signal);
    if (!Array.isArray(r.transactions)) return undefined;
    for (const tx of r.transactions) {
      if (!isRecord(tx) || typeof tx.ledger !== 'number') continue;
      if (tx.ledger > ledger) return undefined;
      if (tx.ledger === ledger && tx.status === 'SUCCESS' && isHash(tx.txHash) && carries(tx.envelopeXdr, needle)) return tx.txHash;
    }
    if (r.transactions.length === 0 || typeof r.cursor !== 'string' || r.cursor === '') return undefined;
    params = { pagination: { cursor: r.cursor, limit: TRANSACTIONS_PAGE } };
  }
  return undefined;
}

/** What one kind of evidence says about the request. */
type Verdict =
  | { is: 'success'; txHash?: string }
  | { is: 'possible' }
  | { is: 'ruled-out'; txHash?: string }
  | { is: 'lost' };

/** Through the wallet's envelopes: round 1's rules, those of checkRecord. */
async function byEnvelopes(rpcUrl: string, record: OperationsRecord, signal: AbortSignal | undefined): Promise<Verdict> {
  const answers: { hash: string; r: TransactionAnswer }[] = [];
  for (const hash of record.hashes) {
    const r = await getTransaction(rpcUrl, hash, signal);
    if (r.status === 'SUCCESS') return { is: 'success', txHash: hash };
    answers.push({ hash, r });
  }
  // The most cautious view across the answers: the earliest latest ledger, the latest oldest one.
  const latest = Math.min(...answers.map((a) => a.r.latestLedger));
  const oldest = Math.max(...answers.map((a) => a.r.oldestLedger));
  // It can be in ledger L only while L < maxLedger; the next ledger is latestLedger + 1.
  const open = latest + 1 < record.maxLedger;
  // Unseen means not applied only while the RPC keeps every ledger it could have been applied in.
  const forgotten = oldest > record.firstLedger;
  const failed = answers.find((a) => a.r.status === 'FAILED');
  if (failed) {
    // Taken as a call the account authorised (the cautious case): an earlier
    // envelope not seen may still have been applied, and used the nonce the
    // failed one then lacked.
    const unseen = answers.some((a) => a.r.status === 'NOT_FOUND');
    if (!unseen) return { is: 'ruled-out', txHash: failed.hash };
    if (open) return { is: 'possible' };
    if (forgotten) return { is: 'lost' };
    return { is: 'ruled-out', txHash: failed.hash };
  }
  if (open) return { is: 'possible' };
  if (forgotten) return { is: 'lost' };
  return { is: 'ruled-out' };
}

/** Through the account's authorization, used in any transaction: its nonce entry, at that answer's own latest ledger. */
async function byAuthorization(rpcUrl: string, auth: Authorization, signal: AbortSignal | undefined): Promise<Verdict> {
  const nonce = await getNonce(rpcUrl, auth.nonceKey, signal);
  if (nonce.entry) {
    // Used: that it took effect is enough; the transaction is looked for, at best.
    let txHash: string | undefined;
    const pattern = authorizationPattern(auth.nonceKey, auth.expirationLedger);
    if (nonce.entry.lastModified !== null && pattern !== null) {
      try {
        txHash = await findTransaction(rpcUrl, nonce.entry.lastModified, pattern, signal);
      } catch (e) {
        if (e instanceof Aborted) throw e;
      }
    }
    return txHash === undefined ? { is: 'success' } : { is: 'success', txHash };
  }
  const L = nonce.latestLedger;
  if (L <= auth.expirationLedger) return { is: 'possible' };
  if (L <= auth.conclusiveUntilLedger) return { is: 'ruled-out' };
  return { is: 'lost' };
}

/** The table: success, then possible, then lost, then failed. */
function decide(verdicts: Verdict[]): Answer<OperationsStatus> {
  const success = verdicts.find((v) => v.is === 'success');
  if (success) return success.txHash === undefined ? { status: 'success' } : { status: 'success', txHash: success.txHash };
  if (verdicts.some((v) => v.is === 'possible')) return { status: 'pending' };
  if (verdicts.some((v) => v.is === 'lost')) return { error: errors.statusUnknown() };
  const failed = verdicts.find((v): v is { is: 'ruled-out'; txHash: string } => v.is === 'ruled-out' && v.txHash !== undefined);
  return failed ? { status: 'failed', txHash: failed.txHash } : { status: 'failed' };
}

/** Looks the record up and decides. */
export async function operationsStatus(rpcUrl: string, record: OperationsRecord, signal: AbortSignal | undefined): Promise<Answer<OperationsStatus>> {
  try {
    const envelopes = await byEnvelopes(rpcUrl, record, signal);
    // The envelope's own success needs nothing more.
    if (envelopes.is === 'success' || !record.authorization) return decide([envelopes]);
    return decide([envelopes, await byAuthorization(rpcUrl, record.authorization, signal)]);
  } catch (e) {
    if (e instanceof Aborted) return { error: errors.aborted() };
    return { error: errors.rpcUnavailable(e instanceof Error ? e.message : 'The RPC could not be reached.') };
  }
}
