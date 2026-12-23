import { useEffect, useRef } from 'react';
import { useDevState } from './devState';

/** Development only: `?state=` one of `states` confirms by itself, once, as soon as what the screen shows is ready to sign. */
export function useDevConfirm(ready: boolean, confirm: () => void, states: readonly string[] = ['waiting']): void {
  const dev = useDevState();
  const started = useRef(false);
  useEffect(() => {
    if (dev !== null && states.includes(dev) && ready && !started.current) {
      started.current = true;
      confirm();
    }
  });
}
