import { useEffect, useRef, useState } from 'react';
import { FeeShort } from '../../../app/FeeShort';
import { ConfirmButton, PasskeyPanel, Sheet } from '../../../design/components';
import { useDevConfirm } from '../../../app/useDevConfirm';
import { usePrepared } from '../../../app/usePrepared';
import { nextStep, useRetryPreparation, type OperationState } from '../useOperation';
import { OperationSteps } from '../OperationSteps';
import { useMessages } from '../../../i18n';
import { useWalletService } from '../../../wallet/context';
import { ConfirmationProblem } from '../../../app/PreparationProblem';
import { REMOVE_STEPS, type PasskeyInfo, type PendingOperation, type RemoveStep } from '../../../wallet/types';

type Pane = { kind: 'form' | 'wait' | 'offline' } | Extract<OperationState<RemoveStep>, { step: RemoveStep }>;

/** With every step done and the removal still on record, its last one: trying again then finishes it. */
function firstRemaining(op: PendingOperation<RemoveStep>): RemoveStep {
  return nextStep(op) ?? 'fee-account';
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
  // The passkey the dev shortcut opened: opened again by StrictMode's double effects, its removal goes on.
  const started = useRef('');
  const [pane, setPane] = useState<Pane>({ kind: 'form' });
  const [operation, setOperation] = useState<PendingOperation<RemoveStep> | null>(null);

  useEffect(() => {
    if (autoStart && passkey && started.current === passkey.id) return;
    setPane({ kind: 'form' });
    setOperation(null);
    if (autoStart && passkey) started.current = passkey.id;
  }, [passkey]); // autoStart only matters when the sheet opens

  useEffect(() => {
    if (!resume) return;
    setOperation(resume.operation);
    setPane({ kind: 'stopped', step: firstRemaining(resume.operation) });
  }, [resume]);

  const prepared = usePrepared(passkey && pane.kind === 'form' ? { kind: 'remove', passkeyId: passkey.id } : null);
  const retryPrepared = useRetryPreparation(operation, pane.kind === 'stopped' && pane.gone !== true);

  useDevConfirm(passkey !== null && prepared.ready, () => passkey && remove(passkey), ['remove-wait']);

  if (!passkey && !resume) return <Sheet open={false} onClose={onClose} labelledBy="remove-title">{null}</Sheet>;
  const name = passkey?.name ?? resume?.name ?? '';

  // Called from a tap: a step that must be signed again starts its passkey prompt at once.
  async function run(op: PendingOperation<RemoveStep>) {
    setPane({ kind: 'running', step: firstRemaining(op) });
    const running = op.run((step) => setPane({ kind: 'running', step }));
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
  const busy = pane.kind === 'running';

  return (
    <Sheet open onClose={busy ? () => undefined : close} labelledBy="remove-title">
      {(pane.kind === 'offline' || (pane.kind === 'form' && prepared.failed)) && (
        <div>
          <h2 id="remove-title">{m.settings.removeTitle(name)}</h2>
          <ConfirmationProblem prepared={prepared} offline={pane.kind === 'offline'} onRetry={() => setPane({ kind: 'form' })} />
        </div>
      )}
      {pane.kind === 'form' && prepared.state === 'fee-short' && (
        <div>
          <h2 id="remove-title">{m.settings.removeTitle(name)}</h2>
          <FeeShort cost={prepared.cost} />
        </div>
      )}
      {pane.kind === 'form' && !prepared.failed && prepared.state !== 'fee-short' && (
        <div>
          <h2 id="remove-title">{m.settings.removeTitle(name)}</h2>
          <p className="lead">{m.settings.removeLead(name)}</p>
          <div className="stack">
            <ConfirmButton busy={!prepared.ready} onTap={() => passkey && remove(passkey)}>
              {m.settings.removeButton}
            </ConfirmButton>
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
      {(pane.kind === 'running' || pane.kind === 'stopped') && (
        <div>
          <h2 id="remove-title">{busy ? m.settings.removing(name) : m.settings.removeStopped(name)}</h2>
          <OperationSteps steps={REMOVE_STEPS} state={pane} retry={retryPrepared} onTryAgain={() => operation && void run(operation)} />
        </div>
      )}
    </Sheet>
  );
}
