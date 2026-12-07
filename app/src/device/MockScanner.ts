import type { QrScanner, ScanOptions, ScanPurpose, ScanSession } from './scanner';

export interface MockScannerOptions {
  /**
   * A scan the page starts by itself: 'wait' shows the camera (in the page's
   * box or the overlay) until it is cancelled or a tap scans instead (tests);
   * 'skip' reads nothing and shows nothing (the development screen picker,
   * whose states stay as they are). A tapped scan reads the sample at once.
   */
  autoStart?: 'wait' | 'skip';
}

/**
 * Stands in for the camera: returns a sample for each purpose. The samples
 * come from a source (the mock wallet), so a scanned pairing code or add
 * request matches the mock world.
 */
export class MockScanner implements QrScanner {
  /** Every scan asked for, for tests. */
  readonly started: { purpose: ScanPurpose; auto: boolean }[] = [];
  private current: ScanSession | null = null;
  private ids = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly sample: (purpose: ScanPurpose) => string | Promise<string>,
    private readonly options: MockScannerOptions = {},
  ) {}

  session(): ScanSession | null {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async scan(purpose: ScanPurpose, options: ScanOptions = {}): Promise<string | null> {
    this.current?.cancel();
    const auto = options.auto === true;
    this.started.push({ purpose, auto });
    if (!auto) return this.sample(purpose);
    if (this.options.autoStart === 'skip') return null;
    // The camera, on until cancelled.
    return new Promise((resolve) => {
      const id = ++this.ids;
      this.set({
        id,
        purpose,
        problem: null,
        inline: options.inline === true,
        attach: () => undefined,
        cancel: () => {
          if (this.current?.id === id) this.set(null);
          resolve(null);
        },
      });
    });
  }

  private set(session: ScanSession | null): void {
    this.current = session;
    for (const listener of this.listeners) listener();
  }
}
