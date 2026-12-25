import type { PasskeyPromptControl, PromptState, PromptWhat } from '../types';

export type TapResult = 'confirmed' | 'cancelled';

/**
 * The mock's stand-in for the operating system's passkey prompt: every
 * ceremony waits until the app's "Confirm with your passkey" panel is tapped,
 * but one no tap started (waitUntapped), where the panel is not to be tapped.
 */
export class TapPrompt implements PasskeyPromptControl {
  private pending: ((result: TapResult) => void) | null = null;
  // Kept, not made when asked for: useSyncExternalStore needs a stable snapshot.
  private snapshot: PromptState = { waiting: false };
  private readonly listeners = new Set<() => void>();
  private autoConfirmed = 0;

  /** Development: the next `count` ceremonies confirm without a tap. */
  autoConfirm(count: number): void {
    this.autoConfirmed = count;
  }

  /**
   * @param needsTap false only in tests, to show the real wallet's first
   * ceremony of an action (the system prompt is up; the panel is not tapped).
   */
  constructor(private readonly needsTap = true) {}

  state(): PromptState {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Called by the mock service where the real one would call WebAuthn. */
  wait(what?: PromptWhat, needsTap = this.needsTap): Promise<TapResult> {
    // A ceremony left waiting by a screen that went away is cancelled.
    this.settle('cancelled');
    if (this.autoConfirmed > 0) {
      this.autoConfirmed -= 1;
      return Promise.resolve('confirmed');
    }
    return new Promise<TapResult>((resolve) => {
      this.pending = resolve;
      this.set({ waiting: true, needsTap, what });
    });
  }

  /** A ceremony no tap started: the system prompt is up already, and the person confirms there `after` this wait. */
  waitUntapped(after: Promise<void>, what?: PromptWhat): Promise<TapResult> {
    const result = this.wait(what, false);
    const { pending } = this;
    void after.then(() => {
      if (pending !== null && this.pending === pending) this.settle('confirmed');
    });
    return result;
  }

  activate(): void {
    this.settle('confirmed');
  }

  cancel(): void {
    this.settle('cancelled');
  }

  private settle(result: TapResult): void {
    const resolve = this.pending;
    if (!resolve) return;
    this.pending = null;
    resolve(result);
    this.set({ waiting: false });
  }

  private set(snapshot: PromptState): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}
