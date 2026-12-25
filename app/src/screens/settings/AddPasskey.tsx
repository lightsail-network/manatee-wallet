import { useEffect, useRef, useState } from 'react';
import { FeeShort } from '../../app/FeeShort';
import { Link } from 'react-router';
import { checkPasskeyName, nextPasskeyName } from '../../lib/names';
import { BackLink, Bed, ChevronRight, ConfirmButton, Dive, DoneMark, PasskeyPanel, PhoneIcon, Screen, Title, TwoDevicesIcon } from '../../design/components';
import { useMessages } from '../../i18n';
import { useSession, useWalletService } from '../../wallet/context';
import { ADD_STEPS, type AddStep, type NewPasskeyType, type PendingOperation } from '../../wallet/types';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { useOnce } from '../../app/useOnce';
import { useOperation } from './useOperation';
import { OperationSteps } from './OperationSteps';
import { usePrepared } from '../../app/usePrepared';
import { ConfirmationProblem } from '../../app/PreparationProblem';
import { passkeysOf } from './levels';
import { SupportedList } from '../onboarding/SupportedList';
import { useConfirmAfterCreate } from '../../app/timing';

type Phase = 'choose' | 'name' | 'creating' | 'confirm' | 'progress' | 'done' | 'unsupported';

/**
 * Add a passkey on this device: create it, then confirm with the one in use,
 * which is asked for by itself first, and from a button if that did not go through.
 * Asked for with ML-DSA first where the network takes it (the password manager
 * picks); if that makes nothing, "Use P-256 instead" or "Try again", each from
 * its own tap. A P-256 passkey is added with post-quantum protection on.
 */
export function AddPasskey() {
  const m = useMessages();
  const service = useWalletService();
  const session = useSession();
  const dev = useDevState();
  const [phase, setPhase] = useState<Phase>(dev === 'name' || dev === 'ml-dsa-failed' ? 'name' : 'choose');
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState('');
  const [offline, setOffline] = useState(false);
  const first: NewPasskeyType = service.mlDsaPasskeysAvailable() ? 'ML-DSA-87' : 'P-256';
  // An ML-DSA-first attempt that made nothing: P-256 from now on, unless "Try again".
  const [mlDsaFailed, setMlDsaFailed] = useState(dev === 'ml-dsa-failed');
  const confirmAfterMs = useConfirmAfterCreate();
  const op = useOperation<AddStep>();
  const stopped = op.state.kind === 'stopped';
  const title = {
    choose: m.addPasskey.title,
    name: m.addPasskey.nameTitle,
    creating: m.addPasskey.creatingTitle,
    confirm: m.addPasskey.confirmTitle(name),
    progress: stopped ? m.addPasskey.stopped(name) : m.addPasskey.adding(name),
    done: m.addPasskey.added(name),
    unsupported: m.addPasskey.unsupportedTitle,
  }[phase];
  usePage(title, `${phase}${stopped ? '-stopped' : ''}`);

  useEffect(() => {
    void service.listRules().then((list) => setName((current) => current || nextPasskeyName(passkeysOf(list).map((p) => p.name))));
  }, [service]);

  // An addition that did not finish (also after a reload) shows its steps and "Try again".
  useOnce(() => {
    void service.getPendingOperation().then((pending) => {
      if (pending?.kind !== 'add-passkey') return;
      setName(pending.name);
      op.resume(pending.operation);
      setPhase('progress');
    });
  });

  // Development: ?state=creating (creating-p256: P-256 alone) starts creating.
  useOnce(() => {
    if (dev === 'creating' || dev === 'creating-p256') {
      void service.listRules().then((list) => create(nextPasskeyName(passkeysOf(list).map((p) => p.name)), dev === 'creating-p256' ? 'P-256' : first));
    }
  });

  async function create(chosen = name, as: NewPasskeyType = mlDsaFailed ? 'P-256' : first) {
    const named = checkPasskeyName(chosen);
    if (!named.ok) {
      setNameError(named.reason === 'empty' ? m.common.nameEmpty : m.common.nameTooLong);
      document.getElementById('new-name')?.focus();
      return;
    }
    setNameError('');
    setPhase('creating');
    const made = await service.createAdditionalPasskey(named.name, as, { confirmAfterMs });
    if (made.ok) return setPhase('confirm');
    // Cancelled or refused, the page cannot tell which: back to the form, with P-256 one tap away.
    if (as === 'ML-DSA-87' && (made.reason === 'cancelled' || made.reason === 'unsupported')) {
      setMlDsaFailed(true);
      return setPhase('name');
    }
    if (made.reason === 'unsupported') return setPhase('unsupported');
    if (made.reason === 'name-empty' || made.reason === 'name-too-long') {
      setNameError(made.reason === 'name-empty' ? m.common.nameEmpty : m.common.nameTooLong);
    }
    if (made.reason === 'exists') setNameError(m.common.passkeyExists);
    setPhase('name');
  }

  // Prepared while the confirmation shows; a tap starts the passkey prompt at once.
  const [approving, setApproving] = useState(false);
  const prepared = usePrepared(phase === 'confirm' && !approving ? { kind: 'approve-passkey' } : null);

  // Tried once without a tap, if it could be prepared at the first go. Browsers may refuse that, and the person may
  // dismiss it; the page cannot tell which. From then on it takes the button.
  const [tried, setTried] = useState(false);
  // Marked before the state follows: an effect that React runs twice in development still tries once.
  const attempted = useRef(false);
  const settled = prepared.state !== null && prepared.state !== 'preparing';
  useEffect(() => {
    if (phase !== 'confirm' || attempted.current || !settled) return;
    attempted.current = true;
    setTried(true);
    confirm({ untapped: true });
  });

  function confirm(options?: { untapped: boolean }) {
    if (!prepared.ready) return;
    const approving = service.approveAdditionalPasskey(options);
    setApproving(true);
    void approving.then((approved) => {
      setApproving(false);
      if (!approved.ok) return approved.reason === 'network' ? setOffline(true) : undefined;
      setPhase('progress');
      return run(approved.value);
    });
  }

  /** Adds it, or goes on where it stopped: from a tap, as a step to sign again starts its passkey prompt at once. */
  async function run(operation?: PendingOperation<AddStep>) {
    const outcome = await op.run(operation);
    if (outcome?.ok) setPhase('done');
  }

  return (
    <Screen group="settings">
      <Dive>
        <BackLink to={PATHS.settings} label={m.common.settings} />
      </Dive>
      <Bed>
        {phase === 'choose' && (
          <section>
            <Title>{m.addPasskey.title}</Title>
            <p className="lead">{m.addPasskey.lead}</p>
            <div className="choices">
              <button className="choice" type="button" onClick={() => setPhase('name')}>
                <span className="glyph" aria-hidden="true">
                  <PhoneIcon />
                </span>
                <span className="what">
                  <b>{m.addPasskey.here}</b>
                  <span>{m.addPasskey.hereLine}</span>
                </span>
                <ChevronRight />
              </button>
              <Link className="choice" to={PATHS.addDevice}>
                <span className="glyph" aria-hidden="true">
                  <TwoDevicesIcon />
                </span>
                <span className="what">
                  <b>{m.addPasskey.other}</b>
                  <span>{m.addPasskey.otherLine}</span>
                </span>
                <ChevronRight />
              </Link>
            </div>
          </section>
        )}

        {phase === 'name' && (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <Title>{m.addPasskey.nameTitle}</Title>
            <p className="lead">{m.addPasskey.nameLead(session.passkey.name)}</p>
            <div className="field">
              <label htmlFor="new-name">{m.settings.nameLabel}</label>
              <input
                className="input"
                id="new-name"
                autoComplete="off"
                aria-describedby="new-name-hint new-name-error"
                aria-invalid={nameError ? true : undefined}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setNameError('');
                }}
              />
              <p className="hint" id="new-name-hint">
                {m.common.namesArePublic}
              </p>
              {nameError && (
                <p className="error" id="new-name-error" role="alert">
                  {nameError}
                </p>
              )}
            </div>
            {mlDsaFailed && <p className="lead">{m.common.noMlDsa}</p>}
            <div className="stack">
              <button className="btn" type="submit">
                {mlDsaFailed ? m.common.useP256 : m.addPasskey.create}
              </button>
              {mlDsaFailed && (
                <button className="link center" type="button" onClick={() => void create(name, 'ML-DSA-87')}>
                  {m.common.tryAgain}
                </button>
              )}
              <button className="link center" type="button" onClick={() => setPhase('choose')}>
                {m.addPasskey.chooseAnother}
              </button>
            </div>
          </form>
        )}

        {phase === 'creating' && (
          <section>
            <Title>{m.addPasskey.creatingTitle}</Title>
            <PasskeyPanel />
            <div className="stack">
              <button className="link center" type="button" onClick={() => service.passkeyPrompt.cancel()}>
                {m.common.cancel}
              </button>
            </div>
          </section>
        )}

        {phase === 'confirm' && (
          <section>
            <Title>{m.addPasskey.confirmTitle(name)}</Title>
            <ul className="checks">
              <li>
                <span>
                  <b>{m.addPasskey.created(name)}</b>
                </span>
              </li>
              <li className="todo">
                <span>
                  <b>{m.addPasskey.addToWallet(session.passkey.name, (text) => <span className="whole">{text}</span>)}</b>
                </span>
              </li>
            </ul>
            {prepared.state === 'fee-short' ? (
              <FeeShort cost={prepared.cost} />
            ) : offline || prepared.failed ? (
              <ConfirmationProblem prepared={prepared} offline={offline} onRetry={() => setOffline(false)} />
            ) : approving || !tried ? (
              <PasskeyPanel ahead={{ kind: 'confirm', passkey: 'current', name: session.passkey.name }} />
            ) : (
              <div className="stack">
                <ConfirmButton busy={!prepared.ready} onTap={() => confirm()}>
                  {m.passkey.confirmButton}
                </ConfirmButton>
              </div>
            )}
          </section>
        )}

        {phase === 'progress' && (
          <section>
            <Title>{stopped ? m.addPasskey.stopped(name) : m.addPasskey.adding(name)}</Title>
            <OperationSteps steps={ADD_STEPS} state={op.state} retry={op.retry} onTryAgain={() => void run()} />
          </section>
        )}

        {phase === 'done' && (
          <section>
            <DoneMark />
            <Title>{m.addPasskey.added(name)}</Title>
            <p className="lead">{m.addPasskey.addedLead}</p>
            <div className="stack">
              <Link className="btn" to={PATHS.settings}>
                {m.common.backToSettings}
              </Link>
            </div>
          </section>
        )}

        {phase === 'unsupported' && (
          <section>
            <Title>{m.addPasskey.unsupportedTitle}</Title>
            <p className="lead">{m.addPasskey.unsupportedLead}</p>
            <SupportedList copyLink={false} />
            <div className="stack">
              <button className="btn" type="button" onClick={() => setPhase('name')}>
                {m.addPasskey.trySomewhereElse}
              </button>
              <Link className="btn ghost" to={PATHS.settings}>
                {m.common.backToSettings}
              </Link>
            </div>
          </section>
        )}
      </Bed>
    </Screen>
  );
}
