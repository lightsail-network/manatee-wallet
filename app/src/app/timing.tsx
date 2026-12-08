import { createContext, useContext } from 'react';

/** How often screens poll the wallet. Tests make it short. */
export interface Timing {
  pollMs: number;
  /** How often a live screen (home, the fee account) reads balances again while it is visible. */
  refreshMs?: number;
}

/** A live screen's refresh while visible: one request for every balance. */
export const REFRESH_MS = 15_000;

export const TimingContext = createContext<Timing>({ pollMs: 1500 });

export function useTiming(): Timing {
  return useContext(TimingContext);
}
