// Passkey actions prepared before the tap (see PreparedAction): each is
// recorded once (simulated, its digest computed) and kept fresh in the
// background while a screen watches it. The tap then takes the prepared call
// synchronously and starts the passkey prompt as its first act; iPhone
// Safari shows the prompt only in direct answer to a tap.

import type { UnsignedCall } from '@manatee/chain';
import type { PasskeyRule } from '@manatee/core';
import { ArchivedEntriesError, AuthorizationMismatchError, SharedCodeArchivedError } from '@manatee/chain';
import type { ActionCost, PreparationProblem, PreparationState, PreparedAction } from '../types';
import { NetworkUnavailable } from '../errors';
import { isNetworkFailure } from './chainConfig';

/** Thrown by a build when the action cannot be signed as it stands, and the screen can say why. */
export class PreparationRefused extends Error {
  constructor(
    readonly problem: PreparationProblem,
    options?: { cause?: unknown },
  ) {
    super(`the action cannot be signed: ${problem.kind}`, options);
    this.name = 'PreparationRefused';
  }
}

/** How a failed build shows: not reached (or an RPC not to be trusted: offer another), or refused, with why when known. */
function failureOf(error: unknown): { state: PreparationState; problem: PreparationProblem | null } {
  if (error instanceof NetworkUnavailable || isNetworkFailure(error) || error instanceof AuthorizationMismatchError || error instanceof ArchivedEntriesError) {
    return { state: 'unavailable', problem: null };
  }
  if (error instanceof SharedCodeArchivedError) return { state: 'refused', problem: { kind: 'shared-code-archived' } };
  if (error instanceof PreparationRefused) return { state: 'refused', problem: error.problem };
  return { state: 'refused', problem: null };
}

/** What a tap needs to start the prompt at once, and to finish after it. */
export type Built =
  | {
      kind: 'call';
      unsigned: UnsignedCall;
      /** As the screen shows it; the final fee is limited by it. */
      cost: ActionCost;
      /** For how many ledgers it was recorded. Default VALID_FOR. */
      validFor?: number;
      /** The next of its kind takes over its nonce: signed and not sent, it does not hold the action back. */
      replaceable?: true;
      /** Whoever watches it leaves once it is signed: not prepared again for them. */
      once?: true;
      addAsset?: boolean;
      /** The rule that signs: its passkey answers the prompt. */
      rule: PasskeyRule;
      label: string;
      /** Checks the PRF output of the confirmation; throws when it does not give the expected key. */
      checkPrf?: (prf: Uint8Array) => void;
    }
  /** The call needs a key only this passkey's PRF output gives: one confirmation for it, then the call. */
  | { kind: 'key-first'; rule: PasskeyRule }
  /** The fee account cannot pay for it: top up first. */
  | { kind: 'fee-short'; cost: ActionCost };

/** How many ledgers a recorded call is valid for, unless it says otherwise. */
const VALID_FOR = 120;

/** How a recorded call is kept fresh. */
interface Freshness {
  /** Offered to a tap with at least this many ledgers left. */
  readyAbove: number;
  /** Prepared again with fewer than this left. */
  refreshBelow: number;
  /**
   * Good for a short time only, and so prepared again often: left as it is
   * while the passkey is asked for and while the page is hidden, and, when the
   * network is not reached for a new one, on offer for as long as it is good.
   */
  short: boolean;
}

/**
 * By how many ledgers a call was recorded for. One good for less than usual
 * leaves the tap three quarters of its time, and is prepared again three
 * ledgers before it is too old for that.
 */
export function freshness(validFor = VALID_FOR): Freshness {
  if (validFor >= VALID_FOR) return { readyAbove: 15, refreshBelow: validFor / 2, short: false };
  const readyAbove = Math.ceil((validFor * 3) / 4);
  return { readyAbove, refreshBelow: readyAbove + 3, short: true };
}

/** How often freshness is checked while anything is prepared. */
const CHECK_MS = 5_000;
/** A preparation nobody watches is dropped after this long. */
const DROP_AFTER_MS = 2_000;

interface Entry {
  key: string;
  build: () => Promise<Built>;
  state: PreparationState;
  built: Built | null;
  building: boolean;
  /** The passkey is being asked for with what was built. */
  asking: boolean;
  listeners: Set<() => void>;
  dropTimer: ReturnType<typeof setTimeout> | undefined;
  /** Bumped when what was built no longer counts (spent, a new session or endpoint): a build started before is thrown away. */
  generation: number;
  problem: PreparationProblem | null;
  /** Kept while it is prepared again. */
  cost: ActionCost | null;
}

/** What is prepared is a call good for a short time only. */
const isShort = ({ built }: Entry) => built?.kind === 'call' && freshness(built.validFor).short;

const pageHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

export class Preparations {
  private readonly entries = new Map<string, Entry>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private latest: number | null = null;
  /** The page is in view again: the check of what was left as it is meanwhile. None of that is offered before it is done. */
  private returning: Promise<void> | null = null;

  constructor(private readonly latestLedger: () => Promise<number>) {}

  /** A handle on the preparation for `key`, started (or shared) now. */
  handle(key: string, build: () => Promise<Built>): PreparedAction {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { key, build, state: 'preparing', built: null, building: false, asking: false, listeners: new Set(), dropTimer: undefined, generation: 0, problem: null, cost: null };
      this.entries.set(key, entry);
      void this.rebuild(entry);
      this.ensureTimer();
    } else {
      entry.build = build;
    }
    const e = entry;
    this.scheduleDrop(e);
    const mine = new Set<() => void>();
    return {
      state: () => this.stateOf(e),
      problem: () => (e.state === 'refused' ? e.problem : null),
      cost: () => e.cost,
      subscribe: (listener) => {
        mine.add(listener);
        e.listeners.add(listener);
        clearTimeout(e.dropTimer);
        if (!this.entries.has(e.key)) {
          // Released and dropped, then watched again (React may do this): prepare anew.
          this.entries.set(e.key, e);
          void this.rebuild(e);
          this.ensureTimer();
        } else if (e.state === 'preparing' && !e.building) {
          // Spent or no longer valid while nobody watched: prepared for whoever does now.
          void this.rebuild(e);
        }
        return () => {
          mine.delete(listener);
          e.listeners.delete(listener);
          this.scheduleDrop(e);
        };
      },
      retry: () => {
        if (e.state === 'unavailable' || e.state === 'refused') void this.rebuild(e);
      },
      refresh: () => {
        if (e.state === 'ready' && !e.asking) void this.rebuild(e);
      },
      release: () => {
        for (const listener of mine) e.listeners.delete(listener);
        mine.clear();
        this.scheduleDrop(e);
      },
    };
  }

  /** A new session: nothing prepared for the one before is offered; what is still watched is prepared again. */
  reset(): void {
    for (const entry of [...this.entries.values()]) {
      entry.generation += 1;
      entry.built = null;
      entry.cost = null;
      if (entry.listeners.size > 0) {
        this.set(entry, 'preparing');
        void this.rebuild(entry);
      } else {
        clearTimeout(entry.dropTimer);
        this.entries.delete(entry.key);
      }
    }
    if (this.entries.size === 0) this.stopTimer();
  }

  /** What was prepared for these keys no longer counts (the pairing code it was checked against is gone): prepared again for whoever still watches. */
  invalidate(match: (key: string) => boolean): void {
    for (const entry of this.entries.values()) {
      if (!match(entry.key)) continue;
      entry.generation += 1;
      entry.built = null;
      this.set(entry, 'preparing');
      if (entry.listeners.size > 0) void this.rebuild(entry);
    }
  }

  /** Synchronously: what the tap uses, when it is ready and fresh; null otherwise. */
  ready(key: string): Built | null {
    const entry = this.entries.get(key);
    if (!entry || this.stateOf(entry) !== 'ready' || !entry.built) return null;
    if (entry.built.kind === 'call' && this.latest !== null && entry.built.unsigned.expiresAt - this.latest < freshness(entry.built.validFor).readyAbove) return null;
    return entry.built;
  }

  /** The passkey is asked for with what is prepared for `key`, until the function returned says how that ended. */
  asking(key: string): (signed: boolean) => void {
    const entry = this.entries.get(key);
    if (!entry) return () => undefined;
    entry.asking = true;
    return (signed) => {
      entry.asking = false;
      // Signed, it is spent or prepared again. Else it is offered again, if it is still good.
      if (!signed && isShort(entry)) this.check(entry);
    };
  }

  /** The prepared call went through: its authorisation is used up, so prepare again for anyone still watching, unless it was wanted once only. */
  spent(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    const once = entry.built?.kind === 'call' && entry.built.once;
    entry.generation += 1;
    entry.built = null;
    this.set(entry, 'preparing');
    if (!once && entry.listeners.size > 0) void this.rebuild(entry);
  }

  /** What was prepared cannot be used after all: the screen says why, and Try again prepares it anew. */
  refuse(key: string, problem: PreparationProblem): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.generation += 1;
    entry.built = null;
    entry.problem = problem;
    this.set(entry, 'refused');
  }

  private async rebuild(entry: Entry): Promise<void> {
    if (entry.building) return;
    entry.building = true;
    const generation = entry.generation;
    if (!entry.built) this.set(entry, 'preparing');
    let stale = false;
    try {
      const built = await entry.build();
      stale = entry.generation !== generation;
      if (!stale) {
        entry.built = built;
        if (built.kind !== 'key-first') entry.cost = built.cost;
        if (built.kind === 'call') this.latest = Math.max(this.latest ?? 0, built.unsigned.recordedAt);
        this.set(entry, built.kind === 'fee-short' ? 'fee-short' : 'ready');
      }
    } catch (error) {
      stale = entry.generation !== generation;
      const failure = failureOf(error);
      if (!stale && !(failure.state === 'unavailable' && isShort(entry))) {
        entry.built = null;
        // Not reached is not the same as refused: the screen says which, and why when it can.
        entry.problem = failure.problem;
        this.set(entry, failure.state);
      }
    } finally {
      entry.building = false;
    }
    // Built for what no longer counts: build again for whoever still watches.
    if (stale && entry.listeners.size > 0) void this.rebuild(entry);
  }

  /** As it is offered: see `returning`. */
  private stateOf(entry: Entry): PreparationState {
    return entry.state === 'ready' && this.returning !== null && isShort(entry) ? 'preparing' : entry.state;
  }

  private set(entry: Entry, state: PreparationState): void {
    entry.state = state;
    for (const listener of [...entry.listeners]) listener();
  }

  private scheduleDrop(entry: Entry): void {
    clearTimeout(entry.dropTimer);
    if (entry.listeners.size > 0) return;
    entry.dropTimer = setTimeout(() => {
      if (entry.listeners.size === 0 && this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
      if (this.entries.size === 0) this.stopTimer();
    }, DROP_AFTER_MS);
  }

  private ensureTimer(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => void this.refresh(), CHECK_MS);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisibility);
  }

  private stopTimer(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility);
  }

  private readonly onVisibility = (): void => {
    if (pageHidden() || ![...this.entries.values()].some(isShort)) return;
    const check = this.refresh();
    this.setReturning(check);
    void check.finally(() => {
      if (this.returning === check) this.setReturning(null);
    });
  };

  private setReturning(check: Promise<void> | null): void {
    this.returning = check;
    for (const entry of this.entries.values()) if (isShort(entry)) this.set(entry, entry.state);
  }

  /** Prepares again what is getting old. */
  private async refresh(): Promise<void> {
    if (this.entries.size === 0) return this.stopTimer();
    if (pageHidden() && [...this.entries.values()].every(isShort)) return;
    try {
      this.latest = await this.latestLedger();
    } catch {
      return;
    }
    for (const entry of this.entries.values()) {
      if (entry.state === 'fee-short' && !entry.building) {
        // Money may have arrived at the fee account: look again.
        void this.rebuild(entry);
        continue;
      }
      if (!(isShort(entry) && (entry.asking || pageHidden()))) this.check(entry);
    }
  }

  private check(entry: Entry): void {
    if (entry.built?.kind !== 'call' || entry.building || this.latest === null) return;
    const left = entry.built.unsigned.expiresAt - this.latest;
    const { readyAbove, refreshBelow } = freshness(entry.built.validFor);
    if (left < readyAbove) {
      entry.built = null;
      this.set(entry, 'preparing');
    }
    if (left < refreshBelow) void this.rebuild(entry);
  }
}
