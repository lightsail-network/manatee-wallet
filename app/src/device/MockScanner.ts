import type { QrScanner, ScanPurpose } from './scanner';

/**
 * Stands in for the camera: returns a sample for each purpose. The samples
 * come from a source (the mock wallet), so a scanned pairing code or add
 * request matches the mock world.
 */
export class MockScanner implements QrScanner {
  constructor(private readonly sample: (purpose: ScanPurpose) => string | Promise<string>) {}

  async scan(purpose: ScanPurpose): Promise<string | null> {
    return this.sample(purpose);
  }
}
