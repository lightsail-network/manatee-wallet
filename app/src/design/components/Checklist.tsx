import { Bubbles } from './Icons';

export type StepState = 'done' | 'now' | 'todo';

/**
 * A progress checklist. The running step shows bubbles; a step that stopped
 * is "now" without them.
 */
export function Checklist({ items, running = true, className }: { items: { key: string; label: string; state: StepState | 'failed' }[]; running?: boolean; className?: string }) {
  return (
    <ul className={className ? `checklist ${className}` : 'checklist'} aria-live="polite">
      {items.map((item) => (
        <li key={item.key} className={item.state === 'todo' ? undefined : item.state}>
          {item.label}
          {item.state === 'now' && running && (
            <>
              {' '}
              <Bubbles />
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** States for an ordered list of steps, given the one running (or stopped). */
export function stepStates<S extends string>(steps: readonly S[], current: S | 'all-done'): Record<S, StepState> {
  const index = current === 'all-done' ? steps.length : steps.indexOf(current);
  const out = {} as Record<S, StepState>;
  steps.forEach((step, i) => {
    out[step] = i < index ? 'done' : i === index ? 'now' : 'todo';
  });
  return out;
}
