/** Typical waits, in milliseconds, before the speed factor. */
export const DELAY = {
  quick: 300,
  network: 700,
  step: 1400,
  transaction: 2600,
  topUp: 2200,
  join: 6000,
  incoming: 6000,
} as const;

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    if (ms <= 0) {
      // Still asynchronous, so every flow behaves the same at any speed.
      queueMicrotask(resolve);
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });
}
