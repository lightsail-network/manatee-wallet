// Pure parts both wallet services share: checking what the person typed and
// sorting core's add request checks into the lines the screen shows.

import {
  encodeContractAddress,
  PAIRING,
  pairingIsForNetwork,
  parseAddRequest,
  parsePairingCode,
  verifyAddRequest,
  type AddRequestProblem,
  type PairingCode,
} from '@manatee/core';
import { checkDestination, checkMemoId, withMemoId, type OwnAddresses } from '../lib/address';
import { parseXlm, type Stroops } from '../lib/amount';
import type { AssetInfo } from '../lib/assets';
import { checkAskedWords } from '../lib/recovery';
import type { PairingCodeCheck, RecoveryCheck, RecoveryInput, RequestCheckItem, SendFieldError, SendPreparation } from './types';

/** The recovery code typed back: the words at the asked positions, every one of them. */
export function checkRecoveryInput(code: readonly string[], asked: readonly number[], input: RecoveryInput): RecoveryCheck {
  const problems = checkAskedWords(code, asked, input.entries);
  const [first] = problems;
  if (!first) return { ok: true };
  return { ok: false, reason: first.reason, position: first.position, invalid: problems.map((p) => p.position) };
}

/** Validates a send and works out the review. */
export function prepareSendDraft(
  draft: { to: string; memoId?: string; amount: string },
  context: { own: OwnAddresses; asset: AssetInfo; balance: Stroops; feeEstimate: Stroops },
): SendPreparation {
  const errors: SendFieldError[] = [];
  const destination = checkDestination(draft.to, context.own);
  if (!destination.ok) {
    if (destination.reason === 'too-short' || destination.reason === 'too-long') {
      errors.push({ field: 'to', reason: destination.reason, length: destination.length, expected: destination.expected });
    } else {
      errors.push({ field: 'to', reason: destination.reason });
    }
  }
  let memoId: bigint | null = null;
  const memoAllowed = destination.ok && destination.type !== 'M' && destination.type !== 'W';
  if (draft.memoId !== undefined && memoAllowed) {
    const memo = checkMemoId(draft.memoId);
    if (memo.ok) memoId = memo.value;
    else errors.push({ field: 'memo', reason: memo.reason });
  }
  const amount = parseXlm(draft.amount);
  if (!amount.ok) errors.push({ field: 'amount', reason: amount.reason });
  else if (amount.stroops > context.balance) errors.push({ field: 'amount', reason: 'over-balance', available: context.balance });

  // The memo ID goes into the address; never dropped silently when it cannot.
  const payTo = !destination.ok || memoId === null ? (destination.ok ? destination.address : null) : withMemoId(destination.address, memoId);
  if (destination.ok && memoId !== null && payTo === null) errors.push({ field: 'memo', reason: 'too-large' });
  if (errors.length || !destination.ok || !amount.ok || payTo === null) return { ok: false, errors };
  return {
    ok: true,
    review: {
      to: destination.address,
      type: destination.type,
      memoId: memoId === null ? null : memoId.toString(),
      payTo,
      asset: context.asset,
      amount: amount.stroops,
      feeEstimate: context.feeEstimate,
      walletAfter: context.balance - amount.stroops,
    },
  };
}

/** A pairing code read on the new device (spec section 14): refused for another network. */
export function readPairingText(text: string, networkPassphrase: string, looksLikeAddress: (text: string) => boolean): PairingCodeCheck {
  const value = text.trim();
  if (!value) return { ok: false, reason: 'empty' };
  let pairing: PairingCode;
  try {
    pairing = parsePairingCode(value);
  } catch {
    return { ok: false, reason: looksLikeAddress(value) ? 'address' : 'not-a-code' };
  }
  if (!pairingIsForNetwork(pairing, networkPassphrase)) return { ok: false, reason: 'other-network' };
  return { ok: true, pairing: { code: pairing.text, walletAddress: encodeContractAddress(pairing.contractId) } };
}

/** Problems that mean the text is not an add request at all (spec section 14, check 1). */
const DECODE_PROBLEMS = new Set<AddRequestProblem>(['format', 'version', 'truncated', 'trailing-bytes', 'credential-id-length', 'algorithm', 'public-key', 'fee-key']);

export type SortedAddRequestCheck =
  | { ok: true; checks: RequestCheckItem[] }
  | { ok: false; reason: 'failed-checks'; checks: RequestCheckItem[] }
  | { ok: false; reason: 'not-a-request' };

/**
 * Spec section 14's checks, run by core, sorted into the three lines the
 * screen shows. `mlDsaPasskeys` false: the network cannot take an ML-DSA
 * passkey, so a version 2 request is not one this wallet can add.
 */
export function sortAddRequestCheck(pairingCode: string, request: string, site: { origin: string; rpId: string; mlDsaPasskeys?: boolean }): SortedAddRequestCheck {
  let pairing: PairingCode;
  try {
    pairing = parsePairingCode(pairingCode);
  } catch {
    return { ok: false, reason: 'not-a-request' };
  }
  const text = request.trim();
  if (site.mlDsaPasskeys === false && text.startsWith(PAIRING.requestPrefixMlDsa)) return { ok: false, reason: 'not-a-request' };
  const result = verifyAddRequest({ request: text, pairing, origin: site.origin, rpId: site.rpId });
  const problems = result.ok ? [] : result.problems;
  if (problems.some((p) => DECODE_PROBLEMS.has(p))) return { ok: false, reason: 'not-a-request' };
  const originOk = !problems.some((p) => p === 'origin' || p === 'rp-id-hash' || p === 'cross-origin');
  const pairingOk = !problems.includes('challenge');
  const verifiedOk = problems.every((p) => p === 'origin' || p === 'rp-id-hash' || p === 'cross-origin' || p === 'challenge');
  const checks: RequestCheckItem[] = [
    originOk ? { id: 'origin', ok: true } : { id: 'origin', ok: false, origin: requestOrigin(text) },
    { id: 'pairing', ok: pairingOk },
    { id: 'verified', ok: verifiedOk },
  ];
  return result.ok ? { ok: true, checks } : { ok: false, reason: 'failed-checks', checks };
}

/** The host the request's passkey was made on, from its client data. */
function requestOrigin(request: string): string {
  try {
    const client: unknown = JSON.parse(new TextDecoder().decode(parseAddRequest(request).clientDataJSON));
    const origin = typeof client === 'object' && client !== null && 'origin' in client ? client.origin : '';
    return typeof origin === 'string' ? new URL(origin).host : '';
  } catch {
    return '';
  }
}

/** Three positions of 24 to type back, in order, chosen at random once per code. */
export function randomCheckPositions(random: (n: number) => number): number[] {
  const picked = new Set<number>();
  while (picked.size < 3) picked.add(1 + random(24));
  return [...picked].sort((a, b) => a - b);
}

/** A stable key for a passkey action: the same content gives the same key, whatever the order of fields. */
export function actionKey(action: unknown): string {
  const canonical = (v: unknown): unknown => {
    if (typeof v === 'bigint') return `${v.toString()}n`;
    if (Array.isArray(v)) return v.map(canonical);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]));
    return v;
  };
  return JSON.stringify(canonical(action));
}

const XLM = 10_000_000n;
/** What a top-up restores: 1.5 XLM spendable. */
export const TOP_UP_SPENDABLE = 15n * XLM / 10n;
/** Room for the top-up transaction's own fee. */
export const TOP_UP_FEE_ALLOWANCE = (2n * XLM) / 100n;
/** Above what a pending transaction needs, so the next ones are covered too. */
export const TOP_UP_MARGIN = XLM / 10n;
/** No top-up moves more than this from the wallet; a larger need is sent to the fee account from outside. */
export const TOP_UP_MOST = 10n * XLM;

/**
 * What a top-up moves from the wallet to the fee account: enough for the
 * larger of 1.5 XLM spendable and what a pending transaction needs plus a
 * margin. When the wallet cannot cover that, or it is beyond any sensible
 * top-up, nothing moves and the shortfall is to be sent to the fee account.
 */
export function topUpPlan(p: { balance: Stroops; locked: Stroops; walletBalance: Stroops; need: Stroops | null }): { move: Stroops; sendToFeeAccount: Stroops | null } {
  const target = p.need !== null && p.need + TOP_UP_MARGIN > TOP_UP_SPENDABLE ? p.need + TOP_UP_MARGIN : TOP_UP_SPENDABLE;
  const short = p.locked + target - p.balance;
  if (short <= 0n) return { move: 0n, sendToFeeAccount: null };
  // The top-up is a transaction the fee account pays for: with less than that, it cannot run at all.
  if (p.balance - p.locked < TOP_UP_FEE_ALLOWANCE) return { move: 0n, sendToFeeAccount: short };
  const move = short + TOP_UP_FEE_ALLOWANCE;
  if (move > p.walletBalance || move > TOP_UP_MOST) return { move: 0n, sendToFeeAccount: short };
  return { move, sendToFeeAccount: null };
}
