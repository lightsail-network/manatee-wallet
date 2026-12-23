import { useEffect, useRef, useState } from 'react';
import { FeeShort } from '../../../app/FeeShort';
import { checkPasskeyName } from '../../../lib/names';
import { NetworkProblem, PasskeyPanel, Sheet } from '../../../design/components';
import { useMessages } from '../../../i18n';
import { useWalletService } from '../../../wallet/context';
import type { PasskeyInfo, SubmissionTicket } from '../../../wallet/types';
import { PreparationProblem } from '../../../app/PreparationProblem';
import { usePrepared } from '../../../app/usePrepared';

/** Rename a passkey: a public, on-chain label. One confirmation. */
export function RenameSheet({ passkey, onClose, onDone, autoStart = false }: { passkey: PasskeyInfo | null; onClose: () => void; onDone: (name: string) => void; autoStart?: boolean }) {
  const m = useMessages();
  const service = useWalletService();
  // Starts the dev shortcut once, even under StrictMode's double effects.
  const started = useRef('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [unanswered, setUnanswered] = useState<{ ticket: SubmissionTicket; name: string } | null>(null);
  const [offline, setOffline] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // The rename is prepared as the name is typed; Save then starts the passkey prompt at once.
  const typed = checkPasskeyName(name);
  const prepared = usePrepared(passkey && typed.ok && !waiting && !unanswered ? { kind: 'rename', passkeyId: passkey.id, name: typed.name } : null, 400);

  useEffect(() => {
    if (!passkey) return;
    // Development: open straight on the passkey confirmation, once.
    if (autoStart && started.current === passkey.id) return;
    setName(passkey.name);
    setError('');
    setWaiting(false);
    setUnanswered(null);
    setOffline(false);
    requestAnimationFrame(() => input.current?.select());
    if (autoStart) {
      started.current = passkey.id;
      devStart.current = true;
    }
  }, [passkey]); // autoStart only matters when the sheet opens

  // Development: open straight on the passkey confirmation once the rename is prepared.
  const devStart = useRef(false);
  useEffect(() => {
    if (devStart.current && passkey && prepared.ready) {
      devStart.current = false;
      save(passkey);
    }
  });

  if (!passkey) return <Sheet open={false} onClose={onClose} labelledBy="rename-title">{null}</Sheet>;

  function save(target: PasskeyInfo) {
    if (!typed.ok) {
      setError(typed.reason === 'empty' ? m.common.nameEmpty : m.common.nameTooLong);
      input.current?.focus();
      return;
    }
    if (!prepared.ready) return;
    // The tap's handler starts the passkey prompt before anything else.
    const renaming = service.renamePasskey(target.id, typed.name);
    const newName = typed.name;
    setUnanswered(null);
    setWaiting(true);
    void renaming.then((result) => {
      setWaiting(false);
      if (result.ok) onDone(newName);
      else if (result.reason === 'no-answer') setUnanswered({ ticket: result.ticket, name: newName });
      else if (result.reason === 'network') setOffline(true);
      else if (result.reason === 'failed') setError(m.common.refused);
    });
  }

  // The same signed rename again; once its authorisation has expired, the rename starts over from Save.
  async function retry(pending: { ticket: SubmissionTicket; name: string }) {
    const outcome = await service.resubmit(pending.ticket);
    if (outcome.status === 'confirmed') onDone(pending.name);
    else if (outcome.status === 'failed') {
      setUnanswered(null);
      setError(m.common.refused);
    } else if (outcome.status === 'expired') setUnanswered(null);
  }

  const close = () => {
    service.passkeyPrompt.cancel();
    onClose();
  };

  return (
    <Sheet open onClose={close} labelledBy="rename-title">
      {unanswered ? (
        <div>
          <h2 id="rename-title">{m.settings.renameTitle(passkey.name)}</h2>
          <NetworkProblem onRetry={() => void retry(unanswered)} />
        </div>
      ) : offline || prepared.state === 'unavailable' || prepared.state === 'refused' ? (
        <div>
          <h2 id="rename-title">{m.settings.renameTitle(passkey.name)}</h2>
          <PreparationProblem problem={prepared.problem}
            refused={!offline && prepared.state === 'refused'}
            onRetry={() => {
              setOffline(false);
              prepared.retry();
            }}
          />
        </div>
      ) : prepared.state === 'fee-short' ? (
        <div>
          <h2 id="rename-title">{m.settings.renameTitle(passkey.name)}</h2>
          <FeeShort cost={prepared.cost} />
        </div>
      ) : waiting ? (
        <div>
          <h2 id="rename-title">{m.settings.renameTitle(passkey.name)}</h2>
          <PasskeyPanel />
        </div>
      ) : (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save(passkey);
          }}
        >
          <h2 id="rename-title">{m.settings.renameTitle(passkey.name)}</h2>
          <div className="field">
            <label htmlFor="rename-input">{m.settings.nameLabel}</label>
            <input
              ref={input}
              className="input"
              id="rename-input"
              maxLength={40}
              autoComplete="off"
              aria-describedby="rename-hint rename-error"
              aria-invalid={error ? true : undefined}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError('');
              }}
            />
            <p className="hint" id="rename-hint">
              {m.common.namesArePublic}
            </p>
            {error && (
              <p className="error" id="rename-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="stack">
            <button className="btn" type="submit" aria-busy={(typed.ok && !prepared.ready) || undefined} aria-disabled={(typed.ok && !prepared.ready) || undefined}>
              {m.settings.saveName}
            </button>
            <button className="link" type="button" onClick={close}>
              {m.common.cancel}
            </button>
          </div>
        </form>
      )}
    </Sheet>
  );
}
