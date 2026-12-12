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
 *
 * `refreshMs`, when given, also reloads every so often while the page is
 * visible, and at once when it becomes visible again; nothing while it is
 * hidden. Such a refresh is quiet: when it fails for the network, the last
 * value stays on screen and the next one tries again. Set dropOnFailure
 * when a stale value would be misleading, e.g. a list of accepted assets.
 */
export function useRead<T>(
  load: () => Promise<T>,
  deps: readonly unknown[],
  poll?: { pollMs: number; keepPolling: (value: T) => boolean; refreshMs?: number; dropOnFailure?: boolean },
): Read<T> {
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
    let busy = false;
    let loaded = false;
    let last: T | null = null;
    const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    // The next read: soon while something is moving in, else the live refresh while visible.
    const schedule = (next: T | null) => {
      clearTimeout(timer);
      timer = undefined;
      const p = pollRef.current;
      if (next !== null && p?.keepPolling(next)) timer = setTimeout(() => void run(), p.pollMs);
      else if (p?.refreshMs !== undefined && visible()) timer = setTimeout(() => void run(), p.refreshMs);
    };
    const run = async () => {
      if (busy) return;
      busy = true;
      const quiet = loaded;
      try {
        const next = await loadRef.current();
        if (stopped) return;
        loaded = true;
        last = next;
        setValue(next);
        setRead({ state: 'ready', value: next });
        schedule(next);
      } catch (error) {
        if (stopped) return;
        if (isNetworkUnavailable(error)) {
          if (!quiet || pollRef.current?.dropOnFailure) {
            last = null;
            setValue(null);
            setRead({ state: 'unavailable' });
          }
          if (quiet) schedule(last);
        } else setFailure(error);
      } finally {
        busy = false;
      }
    };
    const onVisibility = () => {
      if (!loaded) return;
      if (visible()) void run();
      else {
        // Something moving in is still followed while hidden; the live refresh is not.
        schedule(last);
      }
    };
    const live = pollRef.current?.refreshMs !== undefined;
    if (live) document.addEventListener('visibilitychange', onVisibility);
    void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
      if (live) document.removeEventListener('visibilitychange', onVisibility);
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
