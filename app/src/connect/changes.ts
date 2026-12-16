// What a call does to the wallet's tokens, and the calls it makes inside.
//
// What leaves the wallet is read from the authorisation it signs: the calls
// in it are all the contract can make as the wallet, so their amounts are
// the most that can leave that way. What comes in is nowhere in it: it is
// read from the trial run's token events, and so is an estimate. So is what
// leaves under an allowance given earlier, which needs no signature.
//
// An asset is named only when the wallet can verify it (token.ts). Any other
// contract may call itself a token and emit what events it likes: its change
// is shown as unverified, and a call the wallet signs on it stays in view.
// Anyone can issue a classic asset with any code, a real Stellar Asset
// Contract included: one the wallet does not list is marked the same way,
// and the calls inside never go by its code.
//
//   touchedTokens   the contracts to verify, in order (pure)
//   effectsOf       what the page shows (pure)

import { type TokenEvent, type Trace, tracedArgs } from '@manatee/chain';
import { type ScVal, bytesToHex, encodeScVal } from '@manatee/core';
import { type CallView, describeCall } from './describe';
import { type TokenAsset, type TokenCall, type TokenView, readTokenCall, tokenView } from './token';

/** A token's amount going out of (below zero) or into the wallet, in its smallest unit. */
export interface TokenChange {
  readonly contract: string;
  /** Null: the wallet cannot verify what it is. */
  readonly asset: TokenAsset | null;
  readonly amount: bigint;
  /** From the trial run; otherwise the amount the wallet signs. */
  readonly estimated: boolean;
}

/** A call made inside the one the site asked for. */
export interface InsideCall {
  readonly call: CallView;
  /** How far inside: 0 for the ones that call makes itself. */
  readonly depth: number;
  /** The wallet's signature allows it. */
  readonly approved: boolean;
  /** It names the wallet among its arguments. */
  readonly mine: boolean;
  /** The code of the asset it is made on, when the wallet lists it. */
  readonly code: string | null;
}

export interface Effects {
  /** What leaves first, then what comes in. */
  readonly changes: readonly TokenChange[];
  /** Allowances the wallet gives or takes away, on assets it can verify. */
  readonly allowances: readonly TokenView[];
  /** Every call inside, in order; empty when the trial run does not tell them. */
  readonly inside: readonly InsideCall[];
  /** Calls the wallet signs besides the root that `changes` and `allowances` do not say, or that `inside` does not have. */
  readonly inner: readonly CallView[];
}

interface Call {
  readonly contract: string;
  readonly fn: string;
  readonly args: readonly ScVal[];
}

export interface EffectsInput {
  /** The calls the wallet's signature allows, the root first; none when the call needs nothing from it. */
  readonly signed: readonly Call[];
  readonly trace: Trace;
  readonly wallet: string;
  readonly latestLedger: number;
}

/** Contracts the wallet does not list that are asked about on the ledger, at most; and so the ones shown for an estimate alone. */
const MAX_LOOKUPS = 8;
/** More calls inside than this are not listed. */
const MAX_INSIDE = 200;

/** Who a token call takes from, when that is the wallet and it keeps nothing of it. */
function takes(call: TokenCall, wallet: string): boolean {
  if (call.from !== wallet) return false;
  const to = call.fn === 'transfer' ? (call.to.muxed?.base ?? call.to.address) : call.fn === 'transfer_from' ? call.to : null;
  return to !== wallet;
}

const touches = (e: TokenEvent, wallet: string) => (e.from === wallet) !== (e.to === wallet);

/**
 * The token contracts whose asset `effectsOf` wants to know: every listed
 * one, and of the others at most `MAX_LOOKUPS`, the ones the wallet signs
 * calls on first, then what leaves it, then what comes in, so that a flood
 * of made-up tokens pushes out only its own kind.
 */
export function touchedTokens({ signed, trace, wallet, latestLedger }: EffectsInput, isListed: (contract: string) => boolean): string[] {
  const events = trace.tokenEvents.filter((e) => touches(e, wallet));
  const contracts = [
    ...signed.filter((c) => readTokenCall(c, wallet, latestLedger) !== null).map((c) => c.contract),
    ...events.filter((e) => e.from === wallet).map((e) => e.contract),
    ...events.map((e) => e.contract),
  ];
  const all = [...new Set(contracts)];
  return [...all.filter(isListed), ...all.filter((c) => !isListed(c)).slice(0, MAX_LOOKUPS)];
}

/** `assets`: what each of `touchedTokens` is, null for one that cannot be verified. `codeOf`: a listed asset's code, by contract. */
export function effectsOf(input: EffectsInput, assets: ReadonlyMap<string, TokenAsset | null>, codeOf: (contract: string) => string | null): Effects {
  const { signed, trace, wallet, latestLedger } = input;
  const reads = signed.map((call) => ({ call, read: readTokenCall(call, wallet, latestLedger) }));

  const moves = new Map<string, { signed: bigint; out: bigint; in: bigint }>();
  const moveOf = (contract: string) => {
    const m = moves.get(contract) ?? { signed: 0n, out: 0n, in: 0n };
    moves.set(contract, m);
    return m;
  };
  for (const { read } of reads) if (read && read.fn !== 'approve' && takes(read, wallet)) moveOf(read.contract).signed += read.amount;
  for (const e of trace.tokenEvents) {
    if (!touches(e, wallet)) continue;
    if (e.from === wallet) moveOf(e.contract).out += e.amount;
    else moveOf(e.contract).in += e.amount;
  }
  const changes: TokenChange[] = [];
  for (const [contract, m] of moves) {
    const asset = assets.get(contract) ?? null;
    if (m.signed > 0n) changes.push({ contract, asset, amount: -m.signed, estimated: false });
    const rest = m.in - (m.out > m.signed ? m.out - m.signed : 0n);
    if (rest !== 0n && assets.has(contract)) changes.push({ contract, asset, amount: rest, estimated: true });
  }
  changes.sort((a, b) => Number(a.amount > 0n) - Number(b.amount > 0n));

  // Said in full above the call: an amount that leaves, or an allowance, on a verified asset.
  const said = ({ read }: (typeof reads)[number]) =>
    read !== null && Boolean(assets.get(read.contract)) && (read.fn === 'approve' ? read.from === wallet : takes(read, wallet) && read.amount > 0n);
  const allowances = reads.flatMap(({ read }) => {
    const asset = read && assets.get(read.contract);
    return read?.fn === 'approve' && read.from === wallet && asset ? [tokenView(read, asset, wallet, latestLedger)] : [];
  });

  const inside = insideOf(input, codeOf);
  return {
    changes,
    allowances,
    inside: inside?.calls ?? [],
    inner: reads.slice(1).flatMap((r) => (inside?.approved.has(r.call) && said(r) ? [] : [describeCall(r.call, wallet)])),
  };
}

const keyOf = (c: Call, args: readonly ScVal[]) => [c.contract, c.fn, ...args.map((a) => bytesToHex(encodeScVal(a)))].join(' ');

/** The calls inside, each signed one found among them; null when they are not known, too many or too large to show. */
function insideOf({ signed, trace, wallet }: EffectsInput, codeOf: (contract: string) => string | null): { calls: InsideCall[]; approved: ReadonlySet<Call> } | null {
  if (trace.calls === null || trace.calls.length > MAX_INSIDE) return null;
  const waiting = signed.slice(1).map((call) => ({ call, key: keyOf(call, tracedArgs(call.args)) }));
  const approved = new Set<Call>();
  try {
    const calls = trace.calls.map((t): InsideCall => {
      const key = keyOf(t, t.args);
      const at = waiting.findIndex((w) => w.key === key);
      const own = at < 0 ? null : (waiting.splice(at, 1)[0]?.call ?? null);
      if (own) approved.add(own);
      const call = describeCall(own ?? t, wallet);
      return { call, depth: t.depth, approved: own !== null, mine: call.args.some((a) => a.value.kind === 'address' && a.value.mine), code: codeOf(t.contract) };
    });
    return { calls, approved };
  } catch {
    return null;
  }
}
