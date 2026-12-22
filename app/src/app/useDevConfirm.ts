import { useEffect, useRef } from 'react';
import { useDevState } from './devState';

/** Development only: `?state=waiting` confirms by itself, once, as soon as what the review shows is ready to sign. */
export function useDevConfirm(ready: boolean, confirm: () => void): void {
  const dev = useDevState();
  const started = useRef(false);
  useEffect(() => {
    if (dev === 'waiting' && ready && !started.current) {
      started.current = true;
      confirm();
    }
  });
}
