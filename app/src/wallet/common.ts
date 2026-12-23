// Pure parts both wallet services share: checking what the person typed and
// sorting core's add request checks into the lines the screen shows.

import {
  encodeContractAddress,
  pairingIsForNetwork,
  parseAddRequest,
  parsePairingCode,
  verifyAddRequest,
  type AddRequestProblem,
  type PairingCode,
  type PasskeyAlgorithm,
} from '@manatee/core';
import { validPaymentMemo } from '@manatee/chain';
import type { NetworkConfig, NetworkId } from '../config/networks';
import { checkDestination, type OwnAddresses } from '../lib/address';
import { parseXlm, type Stroops } from '../lib/amount';
import type { AssetInfo } from '../lib/assets';
import { exchangeDeposit } from '../lib/exchanges';
import { checkAskedWords } from '../lib/recovery';
import type { PairingCodeCheck, PasskeyAction, RecoveryCheck, RecoveryInput, RequestCheckItem, SendDraft, SendFieldError, SendPreparation, SubmissionKind, SubmissionTicket, SwapPath, TicketOf } from './types';

/** The recovery code typed back: the words at the asked positions, every one of them. */
export function checkRecoveryInput(code: readonly string[], asked: readonly number[], input: RecoveryInput): RecoveryCheck {
  const problems = checkAskedWords(code, asked, input.entries);
  const [first] = problems;
  if (!first) return { ok: true };
  return { ok: false, reason: first.reason, position: first.position, invalid: problems.map((p) => p.position) };
}

/** Validates a send and works out the review. */
export function prepareSendDraft(
  draft: SendDraft,
  context: { network: NetworkId; own: OwnAddresses; asset: AssetInfo; balance: Stroops },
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
  if (destination.ok && exchangeDeposit(context.network, destination.address)?.memoRequired && !draft.relay?.memo.trim()) {
    errors.push({ field: 'memo', reason: 'required' });
  } else if (draft.relay && (!validPaymentMemo(draft.relay.memo) || (destination.ok && destination.type !== 'G' && destination.type !== 'M'))) {
    errors.push({ field: 'memo', reason: 'invalid' });
  }
  const amount = parseXlm(draft.amount);
  if (!amount.ok) errors.push({ field: 'amount', reason: amount.reason });
  else if (amount.stroops > context.balance) errors.push({ field: 'amount', reason: 'over-balance', available: context.balance });
  if (errors.length || !destination.ok || !amount.ok) return { ok: false, errors };
  return {
    ok: true,
    review: {
      to: destination.address,
      type: destination.type,
      ...(draft.relay ? { relay: { memo: draft.relay.memo } } : {}),
      asset: context.asset,
      amount: amount.stroops,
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
 * passkey, so a request for one is not one this wallet can add.
 */
export function sortAddRequestCheck(pairingCode: string, request: string, site: { origin: string; rpId: string; mlDsaPasskeys?: boolean }): SortedAddRequestCheck {
  let pairing: PairingCode;
  try {
    pairing = parsePairingCode(pairingCode);
  } catch {
    return { ok: false, reason: 'not-a-request' };
  }
  const text = request.trim();
  if (site.mlDsaPasskeys === false && requestAlgorithm(text) !== 'P-256') return { ok: false, reason: 'not-a-request' };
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

/** The algorithm of the request's passkey, or null when it does not decode. */
function requestAlgorithm(request: string): PasskeyAlgorithm | null {
  try {
    return parseAddRequest(request).publicKey.algorithm;
  } catch {
    return null;
  }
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

/** A step of an operation to sign again, prepared like a passkey action. */
export interface OperationStep {
  kind: 'operation-step';
  operationId: string;
  step: string;
}

/**
 * A stable key for a passkey action: the same content gives the same key,
 * whatever the order of fields. A swap's path is in it by its own key. What a
 * send leaves in the wallet is not in it: one signed and not sent is held back
 * whatever the wallet has received since.
 */
export function actionKey(action: PasskeyAction | OperationStep): string {
  const canonical = (v: unknown): unknown => {
    if (typeof v === 'bigint') return `${v.toString()}n`;
    if (Array.isArray(v)) return v.map(canonical);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]));
    return v;
  };
  if (action.kind === 'swap') return JSON.stringify(canonical({ ...action, order: { ...action.order, path: pathKey(action.order.path) } }));
  if (action.kind === 'send') return JSON.stringify(canonical({ ...action, review: { ...action.review, walletAfter: null } }));
  return JSON.stringify(canonical(action));
}

/** The first ticket of `kind`, or of any kind a screen follows by its ticket. */
export function firstTicket<K extends SubmissionKind>(tickets: readonly SubmissionTicket[], kind?: K): TicketOf<K> | null {
  const found = tickets.find((ticket) => (kind === undefined ? ticket.kind !== 'account-change' : ticket.kind === kind));
  return (found as TicketOf<K> | undefined) ?? null;
}

/** What tells one way to carry out a swap from another. */
export function pathKey(path: SwapPath): string {
  switch (path.venue) {
    case 'aquarius': {
      const { tokenIn, tokenOut, swapsChainXdr } = path.route;
      return `${path.venue} ${tokenIn} ${tokenOut} ${swapsChainXdr}`;
    }
  }
}

/**
 * What a top-up moves from the wallet to the fee account: enough for the
 * larger of what the network's rules keep spendable and what a pending
 * transaction needs plus a margin. When the wallet cannot cover that, or it is beyond any sensible
 * top-up, nothing moves and the shortfall is to be sent to the fee account.
 */
export function topUpPlan(
  network: Pick<NetworkConfig, 'feeRules' | 'amounts'>,
  p: { balance: Stroops; locked: Stroops; walletBalance: Stroops; need: Stroops | null },
): { move: Stroops; sendToFeeAccount: Stroops | null } {
  const { keepSpendable, topUpFee, topUpMost } = network.feeRules;
  const pending = p.need === null ? 0n : p.need + network.amounts.topUpMargin;
  const target = pending > keepSpendable ? pending : keepSpendable;
  const short = p.locked + target - p.balance;
  if (short <= 0n) return { move: 0n, sendToFeeAccount: null };
  // The top-up is a transaction the fee account pays for: with less than that, it cannot run at all.
  if (p.balance - p.locked < topUpFee) return { move: 0n, sendToFeeAccount: short };
  const move = short + topUpFee;
  if (move > p.walletBalance || move > topUpMost) return { move: 0n, sendToFeeAccount: short };
  return { move, sendToFeeAccount: null };
}
