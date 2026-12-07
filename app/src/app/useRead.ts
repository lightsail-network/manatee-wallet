import { useCallback, useEffect, useRef, useState } from 'react';
import { isNetworkUnavailable } from '../wallet/errors';

export type ReadState<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'unavailable' };

export interface Read<T> {
  read: ReadState<T>;
  /** The value once loaded (also while a later read is under way). */
  value: T | null;
  /** Loads again: after "Try again", or to refresh. */
  retry: () => void;
}

/**
 * Loads data from the wallet and turns NetworkUnavailable into a state the
 * screen shows with <NetworkProblem>. Any other error is a bug and is
 * thrown on. `pollMs`, when given, reloads while `keepPolling` says so.
 */
export function useRead<T>(load: () => Promise<T>, deps: readonly unknown[], poll?: { pollMs: number; keepPolling: (value: T) => boolean }): Read<T> {
  const [read, setRead] = useState<ReadState<T>>({ state: 'loading' });
  const [value, setValue] = useState<T | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<unknown>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const pollRef = useRef(poll);
  pollRef.current = poll;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try {
        const next = await loadRef.current();
        if (stopped) return;
        setValue(next);
        setRead({ state: 'ready', value: next });
        const p = pollRef.current;
        if (p?.keepPolling(next)) timer = setTimeout(() => void run(), p.pollMs);
      } catch (error) {
        if (stopped) return;
        if (isNetworkUnavailable(error)) setRead({ state: 'unavailable' });
        else setFailure(error);
      }
    };
    void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // The caller's deps, plus attempt so "Try again" reads again.
  }, [...deps, attempt]);

  // An unexpected error is re-thrown during render so it is not swallowed.
  if (failure) throw failure;

  const retry = useCallback(() => {
    setRead({ state: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  return { read, value, retry };
}
