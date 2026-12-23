import { useEffect, useRef, useState } from 'react';
import { FeeShort } from '../../../app/FeeShort';
import { Checklist, PasskeyPanel, Sheet, stepStates } from '../../../design/components';
import { usePrepared } from '../../../app/usePrepared';
import { useRetryPreparation } from '../useOperation';
import { StoppedActions } from '../StoppedActions';
import { useMessages } from '../../../i18n';
import { useWalletService } from '../../../wallet/context';
import { PreparationProblem } from '../../../app/PreparationProblem';
import type { PasskeyInfo, PendingOperation, RemoveStep } from '../../../wallet/types';

type Pane = { kind: 'form' } | { kind: 'wait' } | { kind: 'offline' } | { kind: 'progress'; step: RemoveStep } | { kind: 'stopped'; step: RemoveStep; gone?: boolean };

const STEPS: readonly RemoveStep[] = ['remove', 'fee-account'];

function firstRemaining(op: PendingOperation<RemoveStep>): RemoveStep {
  const done = op.doneSteps();
  return op.steps.find((s) => !done.includes(s)) ?? 'fee-account';
}

/** Remove another passkey: confirm, then the account and the fee account change. */
export function RemoveSheet({
  passkey,
  resume = null,
  onClose,
  onDone,
  autoStart = false,
}: {
  passkey: PasskeyInfo | null;
  /** A removal that did not finish: the sheet opens on its steps. */
  resume?: { name: string; operation: PendingOperation<RemoveStep> } | null;
  onClose: () => void;
  onDone: (name: string) => void;
  autoStart?: boolean;
}) {
  const m = useMessages();
  const service = useWalletService();
  // Starts the dev shortcut once, even under StrictMode's double effects.
  const started = useRef('');
  const [pane, setPane] = useState<Pane>({ kind: 'form' });
  const [operation, setOperation] = useState<PendingOperation<RemoveStep> | null>(null);

  useEffect(() => {
    // Development: open straight on the passkey confirmation, once.
    if (autoStart && passkey && started.current === passkey.id) return;
    setPane({ kind: 'form' });
    setOperation(null);
    if (autoStart && passkey) {
      started.current = passkey.id;
      devStart.current = true;
    }
  }, [passkey]); // autoStart only matters when the sheet opens

  useEffect(() => {
    if (!resume) return;
    setOperation(resume.operation);
    setPane({ kind: 'stopped', step: firstRemaining(resume.operation) });
  }, [resume]);

  const prepared = usePrepared(passkey && pane.kind === 'form' ? { kind: 'remove', passkeyId: passkey.id } : null);
  const retryPrepared = useRetryPreparation(operation, pane.kind === 'stopped' && pane.gone !== true);

  // Development: open straight on the passkey confirmation once the removal is prepared.
  const devStart = useRef(false);
  useEffect(() => {
    if (devStart.current && passkey && prepared.ready) {
      devStart.current = false;
      remove(passkey);
    }
  });

  if (!passkey && !resume) return <Sheet open={false} onClose={onClose} labelledBy="remove-title">{null}</Sheet>;
  const name = passkey?.name ?? resume?.name ?? '';

  // Called from a tap: a step that must be signed again starts its passkey prompt at once.
  async function run(op: PendingOperation<RemoveStep>) {
    setPane({ kind: 'progress', step: firstRemaining(op) });
    const running = op.run((step) => setPane({ kind: 'progress', step }));
    const outcome = await running;
    if (outcome.ok) onDone(name);
    else setPane({ kind: 'stopped', step: outcome.stoppedAt, gone: outcome.gone === true });
  }

  function remove(target: PasskeyInfo) {
    if (!prepared.ready) return;
    // The tap's handler starts the passkey prompt before anything else.
    const removing = service.removePasskey(target.id);
    setPane({ kind: 'wait' });
    void removing.then((result) => {
      if (!result.ok) return setPane({ kind: result.reason === 'network' ? 'offline' : 'form' });
      setOperation(result.value);
      return run(result.value);
    });
  }

  const close = () => {
    service.passkeyPrompt.cancel();
    onClose();
  };
  const labels: Record<RemoveStep, string> = { remove: m.settings.removingFromWallet, 'fee-account': m.common.settingUpFeeAccount };
  const busy = pane.kind === 'progress';

  return (
    <Sheet open onClose={busy ? () => undefined : close} labelledBy="remove-title">
      {(pane.kind === 'offline' || (pane.kind === 'form' && (prepared.state === 'unavailable' || prepared.state === 'refused'))) && (
        <div>
          <h2 id="remove-title">{m.settings.removeTitle(name)}</h2>
          <PreparationProblem problem={prepared.problem}
            refused={pane.kind === 'form' && prepared.state === 'refused'}
            onRetry={() => {
              setPane({ kind: 'form' });
              prepared.retry();
            }}
          />
        </div>
      )}
      {pane.kind === 'form' && prepared.state === 'fee-short' && (
        <div>
          <h2 id="remove-title">{m.settings.removeTitle(name)}</h2>
          <FeeShort cost={prepared.cost} />
        </div>
      )}
      {pane.kind === 'form' && prepared.state !== 'unavailable' && prepared.state !== 'refused' && prepared.state !== 'fee-short' && (
        <div>
          <h2 id="remove-title">{m.settings.removeTitle(name)}</h2>
          <p className="lead">{m.settings.removeLead(name)}</p>
          <div className="stack">
            <button className="btn" type="button" aria-busy={!prepared.ready || undefined} aria-disabled={!prepared.ready || undefined} onClick={() => passkey && remove(passkey)}>
              {m.settings.removeButton}
            </button>
            <button className="btn ghost" type="button" onClick={close}>
              {m.settings.keepIt}
            </button>
          </div>
        </div>
      )}
      {pane.kind === 'wait' && (
        <div>
          <h2 id="remove-title">{m.settings.removeWait(name)}</h2>
          <PasskeyPanel />
        </div>
      )}
      {(pane.kind === 'progress' || pane.kind === 'stopped') && (
        <div>
          <h2 id="remove-title">{pane.kind === 'progress' ? m.settings.removing(name) : m.settings.removeStopped(name)}</h2>
          <Checklist
            running={pane.kind === 'progress'}
            items={STEPS.map((step) => ({ key: step, label: labels[step], state: stepStates(STEPS, pane.step)[step] }))}
          />
          {pane.kind === 'stopped' && operation && <StoppedActions retry={retryPrepared} gone={pane.gone === true} onTryAgain={() => void run(operation)} />}
        </div>
      )}
    </Sheet>
  );
}
