import { createContext, useContext } from 'react';

/** How often screens poll the wallet. Tests make it short. */
export interface Timing {
  pollMs: number;
}

export const TimingContext = createContext<Timing>({ pollMs: 1500 });

export function useTiming(): Timing {
  return useContext(TimingContext);
}
