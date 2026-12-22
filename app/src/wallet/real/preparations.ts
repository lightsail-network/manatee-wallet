// Passkey actions prepared before the tap (see PreparedAction): each is
// recorded once (simulated, its digest computed) and kept fresh in the
// background while a screen watches it. The tap then takes the prepared call
// synchronously and starts the passkey prompt as its first act; iPhone
// Safari shows the prompt only in direct answer to a tap.

import type { UnsignedCall } from '@manatee/chain';
import type { PasskeyRule } from '@manatee/core';
import { ArchivedEntriesError, AuthorizationMismatchError, FeeTooHighError, SharedCodeArchivedError } from '@manatee/chain';
import type { PreparationProblem, PreparationState, PreparedAction } from '../types';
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
  if (error instanceof FeeTooHighError) return { state: 'refused', problem: { kind: 'fee-too-high', fee: error.fee, limit: error.limit } };
  if (error instanceof SharedCodeArchivedError) return { state: 'refused', problem: { kind: 'shared-code-archived' } };
  if (error instanceof PreparationRefused) return { state: 'refused', problem: error.problem };
  return { state: 'refused', problem: null };
}

/** What a tap needs to start the prompt at once, and to finish after it. */
export type Built =
  | {
      kind: 'call';
      unsigned: UnsignedCall;
      /** For how many ledgers it was recorded. Default VALID_FOR. */
      validFor?: number;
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
  | { kind: 'fee-short' };

/** How many ledgers a recorded call is valid for, unless it says otherwise. */
const VALID_FOR = 120;

/** How a recorded call is kept fresh. */
interface Freshness {
  /** Offered to a tap with at least this many ledgers left. */
  readyAbove: number;
  /** Prepared again with fewer than this left. */
  refreshBelow: number;
}

/**
 * By how many ledgers a call was recorded for. One good for less than usual
 * leaves the tap three quarters of its time, and is prepared again three
 * ledgers before it is too old for that.
 */
export function freshness(validFor = VALID_FOR): Freshness {
  if (validFor >= VALID_FOR) return { readyAbove: 15, refreshBelow: validFor / 2 };
  const readyAbove = Math.ceil((validFor * 3) / 4);
  return { readyAbove, refreshBelow: readyAbove + 3 };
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
  listeners: Set<() => void>;
  dropTimer: ReturnType<typeof setTimeout> | undefined;
  /** Bumped when what was built no longer counts (spent, a new session or endpoint): a build started before is thrown away. */
  generation: number;
  problem: PreparationProblem | null;
}

export class Preparations {
  private readonly entries = new Map<string, Entry>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private latest: number | null = null;

  constructor(private readonly latestLedger: () => Promise<number>) {}

  /** A handle on the preparation for `key`, started (or shared) now. */
  handle(key: string, build: () => Promise<Built>): PreparedAction {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { key, build, state: 'preparing', built: null, building: false, listeners: new Set(), dropTimer: undefined, generation: 0, problem: null };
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
      state: () => e.state,
      problem: () => (e.state === 'refused' ? e.problem : null),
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
        if (e.state === 'ready') void this.rebuild(e);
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
    if (!entry || entry.state !== 'ready' || !entry.built) return null;
    if (entry.built.kind === 'call' && this.latest !== null && entry.built.unsigned.expiresAt - this.latest < freshness(entry.built.validFor).readyAbove) return null;
    return entry.built;
  }

  /** The prepared call went through: its authorisation is used up, so prepare again for anyone still watching. */
  spent(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.generation += 1;
    entry.built = null;
    this.set(entry, 'preparing');
    if (entry.listeners.size > 0) void this.rebuild(entry);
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
        if (built.kind === 'call') this.latest = Math.max(this.latest ?? 0, built.unsigned.recordedAt);
        this.set(entry, built.kind === 'fee-short' ? 'fee-short' : 'ready');
      }
    } catch (error) {
      stale = entry.generation !== generation;
      if (!stale) {
        entry.built = null;
        // Not reached is not the same as refused: the screen says which, and why when it can.
        const failure = failureOf(error);
        entry.problem = failure.problem;
        this.set(entry, failure.state);
      }
    } finally {
      entry.building = false;
    }
    // Built for what no longer counts: build again for whoever still watches.
    if (stale && entry.listeners.size > 0) void this.rebuild(entry);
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
  }

  private stopTimer(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Prepares again what is getting old. */
  private async refresh(): Promise<void> {
    if (this.entries.size === 0) return this.stopTimer();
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
      this.check(entry);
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
