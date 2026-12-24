import type { DeviceStore } from './DeviceStore';
import type { StoredOperation, StoredStep, StoredSubmission } from './records';

/**
 * The submissions and operations of every wallet used on this device, each
 * kept until it is over. A change reads and writes at once: nothing saved in
 * between is lost.
 */
export class UnfinishedWork {
  constructor(private readonly store: DeviceStore) {}

  /** Those of one wallet: never another wallet's, on the same device. */
  submissions(account: string): StoredSubmission[] {
    return this.allSubmissions().filter((s) => s.walletAddress === account);
  }

  async saveSubmission(submission: StoredSubmission): Promise<void> {
    await this.store.write('submissions', [...this.allSubmissions().filter((s) => s.ticket.hash !== submission.ticket.hash), submission]);
  }

  async dropSubmission(hash: string): Promise<void> {
    const others = this.allSubmissions().filter((s) => s.ticket.hash !== hash);
    if (others.length) await this.store.write('submissions', others);
    else await this.store.remove('submissions');
  }

  /** Those of one wallet: never another wallet's, on the same device. */
  operations(account: string): StoredOperation[] {
    return this.allOperations().filter((op) => op.walletAddress === account);
  }

  operation(id: string): StoredOperation | null {
    return this.allOperations().find((op) => op.id === id) ?? null;
  }

  async saveOperation(operation: StoredOperation): Promise<void> {
    await this.store.write('operations', [...this.allOperations().filter((op) => op.id !== operation.id), operation]);
  }

  /** Changes the signed steps of an operation, as they are stored now; nothing when it is gone. */
  async changePending(id: string, change: (pending: StoredStep<string>[]) => StoredStep<string>[]): Promise<void> {
    const operation = this.operation(id);
    // A protection switch keeps no signed steps.
    if (!operation || operation.kind === 'protection') return;
    await this.saveOperation({ ...operation, pending: change(operation.pending) } as StoredOperation);
  }

  async dropOperation(id: string): Promise<void> {
    const others = this.allOperations().filter((op) => op.id !== id);
    if (others.length) await this.store.write('operations', others);
    else await this.store.remove('operations');
  }

  private allSubmissions(): StoredSubmission[] {
    return this.store.readNow('submissions') ?? [];
  }

  private allOperations(): StoredOperation[] {
    return this.store.readNow('operations') ?? [];
  }
}
