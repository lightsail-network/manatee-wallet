// The real wallet's side of the "Confirm with your passkey" panel. Each
// ceremony is started by the service in one of four ways:
// - 'now': the first ceremony of an action, started straight away from the
//   person's own tap on the action's button (the system prompt is up);
// - 'auto': a further ceremony that follows one just finished, started
//   straight away too. Most browsers show it; one that wants a fresh tap
//   refuses it (NotAllowedError, the same error as a cancel), and the
//   ceremony then waits for a tap on the panel, as 'tap' does;
// - 'try': started straight away as 'auto' is, but one that is refused ends
//   there: the screen has a button of its own for the next try;
// - 'tap': a further ceremony started by a tap on the panel.
// Cancel aborts the ceremony through its AbortSignal, or ends a ceremony
// still waiting for its tap.

import type { PasskeyPromptControl, PromptState, PromptWhat } from '../types';

type Ceremony<T> = (signal: AbortSignal) => Promise<T>;

export type CeremonyStart = 'now' | 'auto' | 'try' | 'tap';

interface Current {
  needsTap: boolean;
  what: PromptWhat | undefined;
  controller: AbortController;
  start: (() => void) | null;
  stop: () => void;
}

/** A ceremony the browser (or the person) refused: { ok: false, reason: 'cancelled' }. */
function refused(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as { ok?: unknown; reason?: unknown };
  return v.ok === false && v.reason === 'cancelled';
}

export class CeremonyPrompt implements PasskeyPromptControl {
  private current: Current | null = null;
  private snapshot: PromptState = { waiting: false };
  private readonly listeners = new Set<() => void>();
  /** True while an 'auto' or 'try' ceremony is being started, outside any tap. */
  startingWithoutTap = false;

  state(): PromptState {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  activate(): void {
    const current = this.current;
    const start = current?.start;
    if (!start || !current) return;
    current.start = null;
    // Started: the system prompt is up now, the panel no longer needs a tap.
    current.needsTap = false;
    this.set(current);
    start();
  }

  cancel(): void {
    const current = this.current;
    if (!current) return;
    current.controller.abort();
    current.stop();
  }

  /**
   * Runs one ceremony. All but 'tap' start it before this returns, keeping a
   * tap's user activation if there is one; 'tap' on activate().
   * Resolves "cancelled" when cancelled before it started, or at once when
   * cancelled while it runs. A ceremony that still ends after its cancel
   * (the browser was already done) goes to `late`, so what it made can be
   * cleaned up instead of lost. `what`: said on the panel, where it is not
   * plain which passkey this one is for.
   */
  run<T>(how: CeremonyStart, ceremony: Ceremony<T>, late?: (value: T) => void, what?: PromptWhat): Promise<T | 'cancelled'> {
    this.cancel();
    const controller = new AbortController();
    return new Promise<T | 'cancelled'>((resolve, reject) => {
      let settled = false;
      const finish = (value: T | 'cancelled' | Error) => {
        if (settled) return;
        settled = true;
        if (this.current === current) this.set(null);
        if (value instanceof Error) reject(value);
        else resolve(value);
      };
      const start = (fallBackToTap: boolean) => {
        ceremony(controller.signal).then(
          (value) => {
            if (settled) {
              late?.(value);
              return;
            }
            if (fallBackToTap && !controller.signal.aborted && !settled && this.current === current && refused(value)) {
              // Refused without a tap: wait for one on the panel.
              current.start = () => start(false);
              current.needsTap = true;
              this.set(current);
              return;
            }
            finish(value);
          },
          (error: unknown) => finish(error instanceof Error ? error : new Error(String(error))),
        );
      };
      const current: Current = { needsTap: how === 'tap', what, controller, start: how === 'tap' ? () => start(false) : null, stop: () => finish('cancelled') };
      this.set(current);
      if (how === 'now') start(false);
      if (how === 'auto' || how === 'try') {
        this.startingWithoutTap = true;
        try {
          start(how === 'auto');
        } finally {
          this.startingWithoutTap = false;
        }
      }
    });
  }

  private set(current: Current | null): void {
    this.current = current;
    this.snapshot = current ? { waiting: true, needsTap: current.needsTap, what: current.what } : { waiting: false };
    for (const listener of this.listeners) listener();
  }
}
