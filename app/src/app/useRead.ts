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

interface ReadOptions<T> {
  initial?: T | null;
  pollMs?: number;
  keepPolling?: (value: T) => boolean;
  refreshMs?: number;
  dropOnFailure?: boolean;
  /** The initial value was read a moment ago: the first read waits refreshMs, like those after it. */
  initialIsFresh?: boolean;
  /** Nothing is read while true, and an answer on its way is dropped; read at once when it ends. */
  paused?: boolean;
}

function initialRead<T>(deps: readonly unknown[], value: T | null): { deps: readonly unknown[]; read: ReadState<T>; value: T | null } {
  return { deps, read: value === null ? { state: 'loading' } : { state: 'ready', value }, value };
}

/**
 * Loads data from the wallet and turns NetworkUnavailable into a state the
 * screen shows with <NetworkProblem>. Any other error is a bug and is
 * thrown on. `pollMs`, when given, reloads while `keepPolling` says so.
 *
 * `refreshMs`, when given, also reloads every so often while the page is
 * visible, and at once when it becomes visible again; nothing while it is
 * hidden. With an initial value the first read is also a refresh.
 * Such a refresh is quiet: when it fails for the network, the last
 * value stays on screen and the next one tries again. Set dropOnFailure
 * when a stale value would be misleading, e.g. a list of accepted assets.
 */
export function useRead<T>(
  load: () => Promise<T>,
  deps: readonly unknown[],
  options?: ReadOptions<T>,
): Read<T> {
  const [result, setResult] = useState(() => initialRead<T>(deps, options?.initial ?? null));
  // Discard the old source's value before painting, even if its read just finished.
  if (deps.length !== result.deps.length || deps.some((dep, i) => !Object.is(dep, result.deps[i]))) {
    setResult(initialRead<T>(deps, options?.initial ?? null));
  }
  const { read, value } = result;
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<unknown>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const pollRef = useRef(options);
  pollRef.current = options;
  const paused = options?.paused ?? false;
  const wasPaused = useRef(false);

  useEffect(() => {
    if (paused) {
      wasPaused.current = true;
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    let last: T | null = read.state === 'ready' ? read.value : null;
    let loaded = last !== null;
    const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    // The next read: soon while something is moving in, else the live refresh while visible.
    const schedule = (next: T | null) => {
      clearTimeout(timer);
      timer = undefined;
      const p = pollRef.current;
      if (next !== null && p?.pollMs !== undefined && p.keepPolling?.(next)) timer = setTimeout(() => void run(), p.pollMs);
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
        setResult({ deps, read: { state: 'ready', value: next }, value: next });
        schedule(next);
      } catch (error) {
        if (stopped) return;
        if (isNetworkUnavailable(error)) {
          if (!quiet || pollRef.current?.dropOnFailure) {
            last = null;
            setResult({ deps, read: { state: 'unavailable' }, value: null });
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
    if (loaded && pollRef.current?.initialIsFresh && !wasPaused.current) schedule(last);
    else void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
      if (live) document.removeEventListener('visibilitychange', onVisibility);
    };
    // The caller's deps, plus attempt so "Try again" reads again.
  }, [...deps, attempt, paused]);

  // An unexpected error is re-thrown during render so it is not swallowed.
  if (failure) throw failure;

  const retry = useCallback(() => {
    setResult((current) => ({ ...current, read: { state: 'loading' } }));
    setAttempt((n) => n + 1);
  }, []);

  return { read, value, retry };
}
