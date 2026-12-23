import { useCallback, useEffect, useRef, useState } from 'react';
import { FeeShort } from '../../app/FeeShort';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router';
import { BackLink, Bed, Dive, DoneMark, NetworkProblem, PasskeyPanel, Screen, Title } from '../../design/components';
import { useMessages, type Messages } from '../../i18n';
import { useWalletService, useWalletState } from '../../wallet/context';
import type { PasskeyInfo, ProtectionChange, OverallProtection, SubmissionTicket } from '../../wallet/types';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { useOnce } from '../../app/useOnce';
import { usePrepared } from '../../app/usePrepared';
import { LevelTag, levelLabel, overallProtection, passkeysOf } from './levels';
import { PreparationProblem } from '../../app/PreparationProblem';
import { isNetworkUnavailable } from '../../wallet/errors';

type Phase = 'intro' | 'step1' | 'between' | 'step2' | 'done' | 'undo' | 'undone' | 'mismatch' | 'no-answer';
const PHASES: readonly Phase[] = ['intro', 'step1', 'between', 'step2', 'done', 'undo', 'undone', 'mismatch'];

/**
 * Turning post-quantum protection on or off: two confirmations, one per
 * step. After step 1 the person can stop and go back to how it was.
 */
export function Protection() {
  const m = useMessages();
  const service = useWalletService();
  const { refresh } = useWalletState();
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  // A switch of this passkey stopped half way decides the direction, whatever the link said.
  const [halfway, setHalfway] = useState<ProtectionChange | null>(null);
  const change: ProtectionChange = halfway ?? (params.get('turn') === 'off' ? 'off' : 'on');
  const dev = useDevState();
  // Arriving from sign-in with a switch stopped half way: step 1 is done.
  const step1Done = (useLocation().state as { step1Done?: boolean } | null)?.step1Done === true;
  const [phase, setPhase] = useState<Phase>(step1Done ? 'between' : 'intro');

  // Also when coming back from settings, or after a reload: a stored half-done switch of this passkey is step 2's.
  useOnce(() => {
    void service.getPendingOperation().then(
      (pending) => {
        if (pending?.kind !== 'protection' || pending.passkeyId !== id) return;
        setHalfway(pending.change);
        setPhase((current) => (current === 'intro' ? 'between' : current));
      },
      () => undefined,
    );
  });
  const [passkey, setPasskey] = useState<PasskeyInfo | null>(null);
  const [overall, setOverall] = useState<{ before: OverallProtection; after: OverallProtection } | null>(null);
  const [missing, setMissing] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [unanswered, setUnanswered] = useState<{ step: 'step1' | 'step2' | 'undo'; ticket: SubmissionTicket } | null>(null);
  usePage(passkey ? titleFor(m, phase, change, passkey.name) : m.settings.pq, phase);

  const load = useCallback(async () => {
    try {
      const list = await service.listRules();
      setUnavailable(false);
      const found = passkeysOf(list).find((p) => p.id === id);
      if (!found) return setMissing(true);
      setPasskey(found);
      setOverall((current) => current ?? { before: overallProtection(list), after: overallProtection(list) });
    } catch (error) {
      if (!isNetworkUnavailable(error)) throw error;
      setUnavailable(true);
    }
  }, [service, id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Each step is prepared while its button shows; the tap starts the passkey prompt at once.
  const action = (kind: 'step1' | 'step2' | 'undo') => ({ kind: 'protection' as const, step: kind, passkeyId: id, change });
  const prepared = {
    step1: usePrepared(passkey && phase === 'intro' ? action('step1') : null),
    step2: usePrepared(passkey && phase === 'between' ? action('step2') : null),
    undo: usePrepared(passkey && phase === 'between' ? action('undo') : null),
  };
  const short = [prepared.step1, prepared.step2, prepared.undo].find((p) => p.state === 'fee-short');
  const [refused, setRefused] = useState(false);
  const [offline, setOffline] = useState<'step1' | 'step2' | 'undo' | null>(null);

  function step(kind: 'step1' | 'step2' | 'undo') {
    if (!prepared[kind].ready) return;
    const run = kind === 'step1' ? service.protectionStep1 : kind === 'step2' ? service.protectionStep2 : service.protectionUndo;
    const running = run.call(service, id, change);
    const before: Phase = kind === 'step1' ? 'intro' : 'between';
    setRefused(false);
    setPhase(kind);
    void running.then(async (outcome) => {
      if (outcome.ok) return landed(kind);
      if (outcome.reason === 'mismatch') return setPhase('mismatch');
      if (outcome.reason === 'no-answer') {
        setUnanswered({ step: kind, ticket: outcome.ticket });
        return setPhase('no-answer');
      }
      if (outcome.reason === 'failed') setRefused(true);
      if (outcome.reason === 'network') setOffline(kind);
      return setPhase(before);
    });
  }

  // The same signed step again; once its authorisation has expired, the step starts over from its button.
  async function retry(pending: { step: 'step1' | 'step2' | 'undo'; ticket: SubmissionTicket }) {
    const outcome = await service.resubmit(pending.ticket);
    if (outcome.status === 'confirmed') return landed(pending.step);
    if (outcome.status === 'no-answer') return;
    setUnanswered(null);
    setRefused(outcome.status === 'failed');
    setPhase(pending.step === 'step1' ? 'intro' : 'between');
  }

  async function landed(kind: 'step1' | 'step2' | 'undo') {
    setUnanswered(null);
    // Home shows the level of the passkey in use: read it again.
    void refresh();
    const next: Phase = kind === 'step1' ? 'between' : kind === 'step2' ? 'done' : 'undone';
    if (next === 'done') {
      const list = await service.listRules();
      setOverall((o) => ({ before: o?.before ?? 'standard', after: overallProtection(list) }));
    }
    setPhase(next);
  }

  // Development: ?state=<phase> opens that step; the waiting ones start their confirmation.
  const devStep = dev === 'step1' || dev === 'step2' || dev === 'undo' ? dev : null;
  const devStarted = useRef(false);
  useOnce(() => {
    const target = PHASES.find((p) => p === dev);
    if (devStep) setPhase(devStep === 'step1' ? 'intro' : 'between');
    else if (target) setPhase(target);
  });
  useEffect(() => {
    if (devStep && !devStarted.current && prepared[devStep].ready) {
      devStarted.current = true;
      step(devStep);
    }
  });

  if (missing) return <Navigate to={PATHS.settings} replace />;
  const name = passkey?.name ?? '';
  const on = change === 'on';

  return (
    <Screen group="settings">
      <Dive>
        <BackLink to={PATHS.settings} label={m.common.settings} />
      </Dive>
      <Bed>
        {unavailable && <NetworkProblem onRetry={() => void load()} />}
        {phase === 'no-answer' && unanswered && <NetworkProblem onRetry={() => void retry(unanswered)} />}
        {(phase === 'intro' || phase === 'between') &&
          (offline !== null || [prepared.step1, prepared.step2, prepared.undo].some((p) => p.state === 'unavailable' || p.state === 'refused')) && (
            <PreparationProblem problem={[prepared.step1, prepared.step2, prepared.undo].find((p) => p.problem)?.problem}
              refused={offline === null && [prepared.step1, prepared.step2, prepared.undo].every((p) => p.state !== 'unavailable')}
              onRetry={() => {
                setOffline(null);
                for (const p of [prepared.step1, prepared.step2, prepared.undo]) if (p.state === 'unavailable' || p.state === 'refused') p.retry();
              }}
            />
          )}
        {(phase === 'intro' || phase === 'between') && short && <FeeShort cost={short.cost} />}
        {refused && (phase === 'intro' || phase === 'between') && (
          <p className="notice warn" role="alert">
            {m.common.refused}
          </p>
        )}
        {passkey && phase === 'intro' && (
          <section>
            <Title>{on ? m.protection.onTitle(name) : m.protection.offTitle(name)}</Title>
            <p className="lead">{on ? m.protection.onLead(name) : m.protection.offLead(name)}</p>
            <div className="stack">
              <button className="btn" type="button" aria-busy={!prepared.step1.ready || undefined} aria-disabled={!prepared.step1.ready || undefined} onClick={() => step('step1')}>
                {m.protection.startStep1}
              </button>
              <Link className="link center" to={PATHS.settings}>
                {m.protection.notNow}
              </Link>
            </div>
          </section>
        )}

        {passkey && phase === 'step1' && (
          <section>
            <Track done={1} />
            <p className="steps">{m.common.stepOf(1, 2)}</p>
            <Title>{on ? m.protection.step1On(name) : m.protection.step1Off(name)}</Title>
            <PasskeyPanel />
          </section>
        )}

        {passkey && phase === 'between' && (
          <section>
            <Track done={1} />
            <p className="steps">{m.protection.step1Done}</p>
            <Title>{m.protection.oneMore}</Title>
            <div className="level-change">
              <span>{on ? m.protection.stillIs(name) : m.protection.alreadyIs(name)}</span>
              <LevelTag level="standard" label={m.common.standard} />
            </div>
            <div className="stack">
              <button className="btn" type="button" aria-busy={!prepared.step2.ready || undefined} aria-disabled={!prepared.step2.ready || undefined} onClick={() => step('step2')}>
                {m.protection.startStep2}
              </button>
              <button className="btn ghost" type="button" aria-busy={!prepared.undo.ready || undefined} aria-disabled={!prepared.undo.ready || undefined} onClick={() => step('undo')}>
                {m.protection.stop}
              </button>
            </div>
          </section>
        )}

        {passkey && phase === 'step2' && (
          <section>
            <Track done={2} />
            <p className="steps">{m.common.stepOf(2, 2)}</p>
            <Title>{on ? m.protection.step2On(name) : m.protection.step2Off(name)}</Title>
            <PasskeyPanel />
          </section>
        )}

        {passkey && phase === 'done' && (
          <section>
            <DoneMark />
            <Title>{on ? m.protection.onDone : m.protection.offDone}</Title>
            <div className="level-change">
              <span>{name}</span>
              {on ? (
                <>
                  <LevelTag level="standard" label={m.common.standard} className="old" />
                  <LevelTag level="post-quantum" label={m.common.postQuantum} />
                </>
              ) : (
                <>
                  <LevelTag level="post-quantum" label={m.common.postQuantum} className="old" />
                  <LevelTag level="standard" label={m.common.standard} />
                </>
              )}
            </div>
            {overall && (
              <p className="para after-level">
                {overall.after !== overall.before ? m.protection.walletNow(levelLabel(m, overall.after)) : m.protection.walletStays(levelLabel(m, overall.after))}
              </p>
            )}
            <div className="stack">
              <Link className="btn" to={PATHS.settings}>
                {m.common.backToSettings}
              </Link>
            </div>
          </section>
        )}

        {passkey && phase === 'undo' && (
          <section>
            <Track done={1} />
            <Title>{m.protection.undoTitle}</Title>
            <PasskeyPanel />
          </section>
        )}

        {passkey && phase === 'undone' && (
          <section>
            <Title>{m.protection.undoneTitle}</Title>
            <div className="level-change">
              <span>{m.protection.is(name)}</span>
              {on ? <LevelTag level="standard" label={m.common.standard} /> : <LevelTag level="post-quantum" label={m.common.postQuantum} />}
              <span>{m.protection.asBefore}</span>
            </div>
            <div className="stack">
              <Link className="btn" to={PATHS.settings}>
                {m.common.backToSettings}
              </Link>
            </div>
          </section>
        )}

        {passkey && phase === 'mismatch' && (
          <section>
            <Title>{m.protection.mismatchTitle}</Title>
            <p className="lead">{m.protection.mismatchLead(name)}</p>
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

function Track({ done }: { done: 1 | 2 }) {
  return (
    <div className="track" aria-hidden="true">
      <i className="on" />
      <i className={done === 2 ? 'on' : undefined} />
    </div>
  );
}

function titleFor(m: Messages, phase: Phase, change: ProtectionChange, name: string): string {
  const on = change === 'on';
  switch (phase) {
    case 'intro':
      return on ? m.protection.onTitle(name) : m.protection.offTitle(name);
    case 'step1':
      return on ? m.protection.step1On(name) : m.protection.step1Off(name);
    case 'between':
      return m.protection.oneMore;
    case 'step2':
      return on ? m.protection.step2On(name) : m.protection.step2Off(name);
    case 'done':
      return on ? m.protection.onDone : m.protection.offDone;
    case 'undo':
      return m.protection.undoTitle;
    case 'undone':
      return m.protection.undoneTitle;
    case 'mismatch':
      return m.protection.mismatchTitle;
    case 'no-answer':
      return m.settings.pq;
  }
}
