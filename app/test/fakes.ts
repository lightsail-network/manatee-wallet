// Stand-ins for parts of the wallet service, for tests that decide what it answers.

import { vi } from 'vitest';
import type { PreparationProblem, PreparationState, PreparedAction, SwapOffer } from '../src/wallet/types';
import type { WalletService } from '../src/wallet/WalletService';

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

/** Every quote from now on comes with these changes. */
export function changeQuotes(service: WalletService, change: (offer: SwapOffer) => Partial<SwapOffer>) {
  const quote = service.quoteSwap.bind(service);
  return vi.spyOn(service, 'quoteSwap').mockImplementation(async (request, signal) => {
    const answer = await quote(request, signal);
    return answer.ok ? { ok: true, offer: { ...answer.offer, ...change(answer.offer) } } : answer;
  });
}
