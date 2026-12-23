import { useEffect, useState } from 'react';
import { usePreparedHandle, type Preparation } from '../../app/usePrepared';
import type { PendingOperation, PreparedAction, StepOutcome } from '../../wallet/types';

export type OperationState<S extends string> =
  | { kind: 'idle' }
  | { kind: 'running'; step: S }
  /** `gone`: refused for good; trying again cannot finish it. */
  | { kind: 'stopped'; step: S; gone?: boolean }
  | { kind: 'done' };

/** The step an operation goes on from; undefined when every one is done. */
export function nextStep<S extends string>(op: PendingOperation<S>): S | undefined {
  const done = op.doneSteps();
  return op.steps.find((step) => !done.includes(step));
}

/** Runs a PendingOperation and remembers it, so "Try again" picks up where it stopped. */
export function useOperation<S extends string>() {
  const [operation, setOperation] = useState<PendingOperation<S> | null>(null);
  const [state, setState] = useState<OperationState<S>>({ kind: 'idle' });

  /** Runs it; called from a tap, the passkey prompt a re-signed step needs starts at once. */
  async function run(op: PendingOperation<S> | null = operation): Promise<StepOutcome<S> | null> {
    if (!op) return null;
    // The first remaining step shows first; the steps run then report themselves.
    const first = nextStep(op);
    if (first !== undefined) setState({ kind: 'running', step: first });
    const running = op.run((step) => setState({ kind: 'running', step }));
    setOperation(op);
    const outcome = await running;
    setState(outcome.ok ? { kind: 'done' } : { kind: 'stopped', step: outcome.stoppedAt, ...(outcome.gone ? { gone: true } : {}) });
    return outcome;
  }

  /** An operation that did not finish (found on load): shown stopped at its next step. */
  function resume(op: PendingOperation<S>): void {
    setOperation(op);
    const next = nextStep(op);
    setState(next === undefined ? { kind: 'done' } : { kind: 'stopped', step: next });
  }

  const stoppedForNow = state.kind === 'stopped' && !state.gone;
  const retry = useRetryPreparation(operation, stoppedForNow);
  return { state, run, resume, retry, steps: operation?.steps ?? [] };
}

/**
 * While an operation is stopped: what "Try again" waits for when the next
 * step must be signed again (its authorisation expired). Ready at once when
 * trying again needs no passkey. The preparation starts in an effect, not
 * during render, and is released when no longer needed.
 */
export function useRetryPreparation<S extends string>(operation: PendingOperation<S> | null, stopped: boolean): Preparation {
  const [handle, setHandle] = useState<PreparedAction | null>(null);
  useEffect(() => {
    const next = stopped && operation ? operation.prepareRetry() : null;
    setHandle(next);
  }, [operation, stopped]);
  const [asked, setAsked] = useState(false);
  useEffect(() => setAsked(stopped && operation !== null), [operation, stopped]);
  const prepared = usePreparedHandle(handle);
  if (handle) return prepared;
  // Until the effect has asked: not ready yet, so a tap cannot run ahead of the preparation.
  if (stopped && operation && !asked) return { state: 'preparing', ready: false, failed: false, retry: () => undefined, refresh: () => undefined };
  return { state: 'ready', ready: true, failed: false, retry: () => undefined, refresh: () => undefined };
}
