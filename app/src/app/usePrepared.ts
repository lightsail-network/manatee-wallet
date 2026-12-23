import { useEffect, useState } from 'react';
import { actionKey } from '../wallet/common';
import { useWalletService } from '../wallet/context';
import type { ActionCost, PasskeyAction, PreparationProblem, PreparationState, PreparedAction } from '../wallet/types';

export interface Preparation {
  /** null: nothing to prepare (yet). */
  state: PreparationState | null;
  ready: boolean;
  /** It could not be prepared: 'unavailable' or 'refused'. */
  failed: boolean;
  /** With 'refused': why, when known. */
  problem?: PreparationProblem | null;
  /** See PreparedAction.cost. */
  cost?: ActionCost | null;
  retry(): void;
  /** See PreparedAction.refresh. */
  refresh(): void;
}

/** A stable key for an action: what it does, not which object describes it. */
function keyOf(action: PasskeyAction | null): string | null {
  return action === null ? null : actionKey(action);
}

/** Watches a preparation handle the screen got elsewhere (an operation's retry). */
export function usePreparedHandle(handle: PreparedAction | null): Preparation {
  const [state, setState] = useState<PreparationState | null>(handle?.state() ?? null);
  const [cost, setCost] = useState<ActionCost | null>(handle?.cost?.() ?? null);
  useEffect(() => {
    const read = () => {
      setState(handle?.state() ?? null);
      setCost(handle?.cost?.() ?? null);
    };
    read();
    if (!handle) return;
    const unsubscribe = handle.subscribe(read);
    return () => {
      unsubscribe();
      handle.release();
    };
  }, [handle]);
  return {
    state,
    ready: state === 'ready',
    failed: state === 'unavailable' || state === 'refused',
    problem: state === 'refused' ? (handle?.problem?.() ?? null) : null,
    cost,
    retry: () => handle?.retry(),
    refresh: () => handle?.refresh(),
  };
}

/**
 * Prepares a passkey action while the screen shows it, so the confirm tap
 * starts the passkey prompt at once. A changed action (a name being typed)
 * is prepared again after `delayMs`. The confirm button waits for `ready`.
 */
export function usePrepared(action: PasskeyAction | null, delayMs = 0): Preparation {
  const service = useWalletService();
  const key = keyOf(action);
  const [handle, setHandle] = useState<PreparedAction | null>(null);
  useEffect(() => {
    setHandle(null);
    if (key === null) return;
    const parsed = action;
    if (parsed === null) return;
    const timer = setTimeout(() => setHandle(service.prepare(parsed)), delayMs);
    return () => {
      clearTimeout(timer);
    };
    // The action is compared by its key; a new object with the same content is the same action.
  }, [key, service, delayMs]); // eslint-disable-line react-hooks/exhaustive-deps
  return usePreparedHandle(handle);
}
