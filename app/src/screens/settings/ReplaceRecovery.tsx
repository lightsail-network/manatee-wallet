import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FeeShort } from '../../app/FeeShort';
import { Link } from 'react-router';
import { Address, BackLink, Bed, Checklist, CopyButton, Dive, DoneMark, PasskeyPanel, Screen, stepStates, Title, Words } from '../../design/components';
import { useMessages } from '../../i18n';
import { useSession, useWalletService } from '../../wallet/context';
import type { ReplaceStep } from '../../wallet/types';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useOnce } from '../../app/useOnce';
import { useDevState } from '../../app/devState';
import { useOperation } from './useOperation';
import { StoppedActions } from './StoppedActions';
import { PreparationProblem } from '../../app/PreparationProblem';
import { usePrepared } from '../../app/usePrepared';
import { PrintCardButton } from '../../app/PrintCardButton';
import { usePrintNothing } from '../../app/printCard';

type Phase = 'intro' | 'words' | 'verify' | 'confirm' | 'wait' | 'progress' | 'done';
const STEPS: readonly ReplaceStep[] = ['old-backup', 'replace', 'fee-account'];

/** A new recovery code; the old one stops working in the same transaction. */
export function ReplaceRecovery() {
  const m = useMessages();
  const service = useWalletService();
  const session = useSession();
  const dev = useDevState();
  const [phase, setPhase] = useState<Phase>('intro');
  const [words, setWords] = useState<readonly string[]>([]);
  const [positions, setPositions] = useState<readonly number[]>([]);
  const [values, setValues] = useState<Record<number, string>>({});
  const [wrong, setWrong] = useState<number[]>([]);
  const inputs = useRef(new Map<number, HTMLInputElement>());
  const op = useOperation<ReplaceStep>();
  const stopped = op.state.kind === 'stopped';
  const titles: Record<Phase, string> = {
    intro: m.replace.title,
    words: m.replace.wordsTitle,
    verify: m.replace.verifyTitle,
    confirm: m.replace.confirmTitle,
    wait: m.replace.confirmTitle,
    progress: stopped ? m.replace.stopped : m.replace.progress,
    done: m.replace.doneTitle,
  };
  usePage(titles[phase], `${phase}${stopped ? '-stopped' : ''}`);
  // The new words on screen, or three of them typed back: printing gives a blank page.
  usePrintNothing(phase === 'words' || phase === 'verify');

  // Leaving the screen: new words not yet approved leave the wallet's memory too.
  useEffect(() => () => service.forgetNewRecoveryCode(), [service]);

  // Once the new code is approved, its words leave the page's memory.
  useEffect(() => {
    if (phase === 'progress' || phase === 'done') {
      setWords([]);
      setValues({});
    }
  }, [phase]);

  async function show(then: Phase = 'words') {
    const [code, check] = await Promise.all([service.newRecoveryCode(), service.getNewRecoveryCheckPositions()]);
    setWords(code);
    setPositions(check);
    setPhase(then);
  }

  // Development: ?state=words|verify|confirm|wait opens that step (the dev
  // page confirms the passkey for the ones after it).
  useOnce(() => {
    if (dev === 'words' || dev === 'verify' || dev === 'confirm') void show(dev);
    if (dev === 'wait') void show('confirm').then(() => setDevWait(true));
    // A replacement that did not finish (also after a reload) shows its steps and "Try again".
    void service.getPendingOperation().then((pending) => {
      if (pending?.kind !== 'replace-recovery-code') return;
      op.resume(pending.operation);
      setPhase('progress');
    });
  });

  const [checking, setChecking] = useState(false);
  async function verify(event: FormEvent) {
    event.preventDefault();
    if (checking || positions.length === 0) return;
    setChecking(true);
    const problems = await service.checkNewRecoveryCode(positions.map((position) => ({ position, value: values[position] ?? '' }))).finally(() => setChecking(false));
    const bad = problems.map((p) => p.position);
    setWrong(bad);
    if (bad[0] !== undefined) return inputs.current.get(bad[0])?.focus();
    setPhase('confirm');
  }

  // Prepared while the confirmation shows; the tap starts the passkey prompt at once.
  const prepared = usePrepared(phase === 'confirm' ? { kind: 'replace-recovery-code' } : null);
  const [offline, setOffline] = useState(false);
  const [devWait, setDevWait] = useState(false);

  function approve() {
    if (!prepared.ready) return;
    const approving = service.approveNewRecoveryCode();
    setPhase('wait');
    void approving.then(async (approved) => {
      if (!approved.ok) {
        if (approved.reason === 'network') setOffline(true);
        return setPhase('confirm');
      }
      setPhase('progress');
      const outcome = await op.run(approved.value);
      if (outcome?.ok) setPhase('done');
    });
  }

  useEffect(() => {
    if (devWait && prepared.ready) {
      setDevWait(false);
      approve();
    }
  });

  const labels: Record<ReplaceStep, string> = { 'old-backup': m.replace.retiring, replace: m.replace.replacing, 'fee-account': m.common.settingUpFeeAccount };
  const current = op.state.kind === 'running' || op.state.kind === 'stopped' ? op.state.step : 'old-backup';

  return (
    <Screen group="settings">
      <Dive>
        <BackLink to={PATHS.recoverySettings} label={m.recoveryPage.title} />
      </Dive>
      <Bed>
        {phase === 'intro' && (
          <section>
            <Title>{m.replace.title}</Title>
            <p className="lead">{m.replace.lead}</p>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void show('words')}>
                {m.replace.show}
              </button>
            </div>
          </section>
        )}

        {phase === 'words' && (
          <section>
            <p className="steps">{m.common.stepOf(1, 3)}</p>
            <Title>{m.replace.wordsTitle}</Title>
            <p className="lead">{m.replace.wordsLead}</p>
            <Words words={words} label={m.recovery.listLabel} />
            <div className="wordbar">
              <CopyButton text={words.join(' ')} label={m.recovery.copyWords} />
              <PrintCardButton address={session.address} />
            </div>
            <div className="section keep-addr">
              <h2>{m.ready.writeItDown}</h2>
              <Address value={session.address} />
              <CopyButton text={session.address} label={m.common.copyWalletAddress} />
            </div>
            <div className="stack">
              <button className="btn" type="button" onClick={() => setPhase('verify')}>
                {m.recovery.saved}
              </button>
            </div>
          </section>
        )}

        {phase === 'verify' && (
          <section>
            <p className="steps">{m.common.stepOf(2, 3)}</p>
            <Title>{m.replace.verifyTitle}</Title>
            <form className="verify" noValidate onSubmit={(e) => void verify(e)}>
              {positions.map((position) => (
                <div className="field" key={position}>
                  <label htmlFor={`w${position}`}>{m.verify.word(position)}</label>
                  <input
                    ref={(el) => {
                      if (el) inputs.current.set(position, el);
                      else inputs.current.delete(position);
                    }}
                    className="input"
                    id={`w${position}`}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-invalid={wrong.includes(position) || undefined}
                    aria-describedby={wrong.length ? 'verify-error' : undefined}
                    value={values[position] ?? ''}
                    onChange={(e) => setValues({ ...values, [position]: e.target.value })}
                  />
                </div>
              ))}
              {wrong.length > 0 && (
                <p className="error" id="verify-error" role="alert">
                  {m.replace.wordsWrong(wrong)}
                </p>
              )}
              <div className="stack">
                <button className="btn" type="submit" aria-disabled={checking || positions.length === 0 || undefined}>
                  {m.verify.checkWords}
                </button>
                <button className="link center" type="button" onClick={() => setPhase('words')}>
                  {m.verify.showAgain}
                </button>
              </div>
            </form>
          </section>
        )}

        {(phase === 'confirm' || phase === 'wait') && (
          <section>
            <p className="steps">{m.common.stepOf(3, 3)}</p>
            <Title>{m.replace.confirmTitle}</Title>
            {phase === 'confirm' ? (
              <>
                <dl className="kv">
                  <dt>{m.replace.newCode}</dt>
                  <dd>{m.replace.checked}</dd>
                  <dt>{m.replace.oldCode}</dt>
                  <dd>{m.replace.stopsWorking}</dd>
                  <dt>{m.replace.confirmWith}</dt>
                  <dd>{session.passkey.name}</dd>
                </dl>
                {prepared.state === 'fee-short' && <FeeShort cost={prepared.cost} />}
                {(offline || prepared.state === 'unavailable' || prepared.state === 'refused') && (
                  <PreparationProblem problem={prepared.problem}
                    refused={!offline && prepared.state === 'refused'}
                    onRetry={() => {
                      setOffline(false);
                      prepared.retry();
                    }}
                  />
                )}
                <div className="stack">
                  <button className="btn" type="button" aria-busy={!prepared.ready || undefined} aria-disabled={!prepared.ready || undefined} onClick={approve}>
                    {m.passkey.confirmButton}
                  </button>
                </div>
              </>
            ) : (
              <PasskeyPanel />
            )}
          </section>
        )}

        {phase === 'progress' && (
          <section>
            <Title>{stopped ? m.replace.stopped : m.replace.progress}</Title>
            <Checklist running={!stopped} items={STEPS.map((step) => ({ key: step, label: labels[step], state: stepStates(STEPS, current)[step] }))} />
            {stopped && (
              <StoppedActions
                retry={op.retry}
                gone={op.state.kind === 'stopped' && op.state.gone === true}
                onTryAgain={() =>
                  void op.run().then((outcome) => {
                    if (outcome?.ok) setPhase('done');
                  })
                }
              />
            )}
          </section>
        )}

        {phase === 'done' && (
          <section>
            <DoneMark />
            <div>
              <Title>{m.replace.doneTitle}</Title>
              <ul className="checks">
                <li>
                  <span>
                    <b>{m.replace.newWorks}</b>
                  </span>
                </li>
                <li>
                  <span>
                    <b>{m.replace.oldGone}</b>
                  </span>
                </li>
              </ul>
            </div>
            <div className="stack">
              <Link className="btn" to={PATHS.settings}>
                {m.common.backToSettings}
              </Link>
            </div>
          </section>
        )}
      </Bed>
    </Screen>
  );
}
