import type { Balances } from './types';

/** One wallet session and RPC endpoint. Only overlapping reads share a request. */
export class BalanceCache {
  last: Balances | null = null;
  private pending: Promise<Balances> | null = null;
  private source = Symbol();
  private readonly listeners = new Set<() => void>();

  // A save can finish after the user leaves Network. Only a change of source
  // should restart an open screen's read, never another screen's refresh.
  readonly key = () => this.source;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  read(load: () => Promise<Balances>): Promise<Balances> {
    if (this.pending) return this.pending;
    const request = load().then((balances) => {
      // A read started before a reset can finish after the next one starts.
      if (this.pending === request) this.last = balances;
      return balances;
    }).finally(() => {
      if (this.pending === request) this.pending = null;
    });
    this.pending = request;
    return request;
  }

  /** A transaction changed balances. The next screen needs a fresh read. */
  invalidate(): void {
    this.last = null;
    this.pending = null;
  }

  reset(): void {
    this.invalidate();
    this.source = Symbol();
    for (const listener of this.listeners) listener();
  }
}
