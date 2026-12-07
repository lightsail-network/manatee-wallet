import type { PasskeyPromptControl, PromptState } from '../types';

export type TapResult = 'confirmed' | 'cancelled';

// Shared objects, so useSyncExternalStore sees a stable snapshot.
const WAITING_FOR_TAP: PromptState = { waiting: true, needsTap: true };
const WAITING: PromptState = { waiting: true, needsTap: false };
const IDLE: PromptState = { waiting: false };

/**
 * The mock's stand-in for the operating system's passkey prompt: every
 * ceremony waits until the app's "Confirm with your passkey" panel is tapped.
 */
export class TapPrompt implements PasskeyPromptControl {
  private pending: ((result: TapResult) => void) | null = null;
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
    return this.pending ? (this.needsTap ? WAITING_FOR_TAP : WAITING) : IDLE;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Called by the mock service where the real one would call WebAuthn. */
  wait(): Promise<TapResult> {
    // A ceremony left waiting by a screen that went away is cancelled.
    this.settle('cancelled');
    if (this.autoConfirmed > 0) {
      this.autoConfirmed -= 1;
      return Promise.resolve('confirmed');
    }
    return new Promise<TapResult>((resolve) => {
      this.pending = resolve;
      this.emit();
    });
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
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
