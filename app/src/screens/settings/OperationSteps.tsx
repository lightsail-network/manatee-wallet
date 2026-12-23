import type { Preparation } from '../../app/usePrepared';
import { Checklist, stepStates } from '../../design/components';
import { useMessages } from '../../i18n';
import type { AddStep, RemoveStep, ReplaceStep } from '../../wallet/types';
import { StoppedActions } from './StoppedActions';
import type { OperationState } from './useOperation';

type Step = AddStep | RemoveStep | ReplaceStep;

/** An operation's steps while it runs; once it stopped, "Try again" under them, or what holds it back. */
export function OperationSteps<S extends Step>({ steps, state, retry, onTryAgain }: { steps: readonly S[]; state: OperationState<S>; retry: Preparation; onTryAgain: () => void }) {
  const m = useMessages();
  const labels: Record<Step, string> = {
    'fee-account': m.common.settingUpFeeAccount,
    add: m.common.addingPasskeyToWallet,
    remove: m.settings.removingFromWallet,
    'old-backup': m.replace.retiring,
    replace: m.replace.replacing,
  };
  const states = stepStates(steps, 'step' in state ? state.step : (steps[0] ?? 'all-done'));
  return (
    <>
      <Checklist running={state.kind !== 'stopped'} items={steps.map((step) => ({ key: step, label: labels[step], state: states[step] }))} />
      {state.kind === 'stopped' && <StoppedActions retry={retry} gone={state.gone === true} onTryAgain={onTryAgain} />}
    </>
  );
}
