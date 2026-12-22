// Stand-ins for parts of the wallet service, for tests that decide what it answers.

import { vi } from 'vitest';
import type { PreparationProblem, PreparationState, PreparedAction } from '../src/wallet/types';

/** A preparation whose state is the test's: `set` changes it for whoever watches. */
export function fakePreparation(state: PreparationState, problem: PreparationProblem | null = null) {
  const listeners = new Set<() => void>();
  const handle = {
    state: () => state,
    problem: () => problem,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    retry: vi.fn(),
    refresh: vi.fn(),
    release: () => undefined,
  } satisfies PreparedAction;
  return {
    handle,
    set(next: PreparationState, why: PreparationProblem | null = null) {
      state = next;
      problem = why;
      listeners.forEach((listener) => listener());
    },
  };
}
