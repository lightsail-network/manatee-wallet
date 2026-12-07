import { useEffect, useRef } from 'react';

/** Runs an effect once per mount, even under StrictMode's double effects. */
export function useOnce(effect: () => void): void {
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    effect();
  }, []);
}
