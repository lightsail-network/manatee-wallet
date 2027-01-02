import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { shortAddress } from '../../lib/address';
import { BackLink, Checklist, NetworkProblem, PasskeyPanel, Screen, Sea, Sheet, Shore, Title } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import { useWalletService, useWalletState } from '../../wallet/context';
import type { PendingOperation } from '../../wallet/types';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useOnce } from '../../app/useOnce';
import { useDevState } from '../../app/devState';
import { SupportedList } from './SupportedList';
import { pendingFeeAccountChange, useSignIn, type SignInShown } from './useSignIn';

type Phase =
  | { kind: 'start' }
  | { kind: 'waiting' }
  | { kind: 'finishing'; stopped: boolean }
  | Exclude<SignInShown, { kind: 'finish' }>;

/** Where Welcome sends a sign-in it started that did not open the wallet. */
export interface SignInState {
  shown: InState<SignInShown>;
}

/** Amounts as strings, as in all router state (TopUpState). */
type InState<T> = T extends unknown ? { [K in keyof T]: T[K] extends bigint ? string : T[K] } : never;

export function signInState(shown: SignInShown): SignInState {
  switch (shown.kind) {
    case 'unfinished':
      return { shown: { ...shown, received: String(shown.received), minimum: String(shown.minimum) } };
    case 'other-device':
      return { shown: { ...shown, waiting: String(shown.waiting), movable: String(shown.movable) } };
    default:
      return { shown };
  }
}

function shownIn(state: SignInState | null): SignInShown | undefined {
  const shown = state?.shown;
  switch (shown?.kind) {
    case 'unfinished':
      return { ...shown, received: BigInt(shown.received), minimum: BigInt(shown.minimum) };
    case 'other-device':
      return { ...shown, waiting: BigInt(shown.waiting), movable: BigInt(shown.movable) };
    default:
      return shown;
  }
}

/** Sign in with a passkey, and every way that can turn out. */
export function SignIn() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const service = useWalletService();
  const { refresh } = useWalletState();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const resume = params.get('resume') === '1';
  const dev = useDevState();
  const signIn = useSignIn();
  const shown = shownIn(location.state as SignInState | null);
  const [phase, setPhase] = useState<Phase>(shown && shown.kind !== 'finish' ? shown : shown ? { kind: 'finishing', stopped: false } : { kind: 'start' });
  const [moveOut, setMoveOut] = useState(false);
  const [retryFinish, setRetryFinish] = useState<() => void>(() => () => undefined);
  usePage(titleFor(phase), phase.kind);

  function titleFor(p: Phase): string {
    switch (p.kind) {
      case 'start':
      case 'waiting':
      case 'unavailable':
        return m.signIn.title;
      case 'finishing':
        return m.signIn.signedIn;
      case 'unfinished':
        return m.signIn.unfinishedTitle;
      case 'other-device':
        return m.signIn.otherTitle;
      case 'no-wallet':
        return m.signIn.noWalletTitle;
      case 'removed':
        return m.signIn.removedTitle;
      case 'fee-key-missing':
        return m.signIn.feeKeyMissing;
      case 'key-unavailable':
        return m.signIn.keyUnavailableTitle;
      case 'unsupported':
        return m.signIn.unsupportedTitle;
    }
  }

  async function begin() {
    setPhase({ kind: 'waiting' });
    const next = await signIn(resume);
    if (next.kind === 'gone') return;
    if (next.kind === 'cancelled') return setPhase({ kind: 'start' });
    if (next.kind === 'finish') return finishPending();
    setPhase(next);
  }

  async function finishPending() {
    const operation = await pendingFeeAccountChange(service);
    if (operation) return finish(operation);
    await refresh(() => navigate(PATHS.home));
  }

  async function finish(operation: PendingOperation<'fee-account'>) {
    setPhase({ kind: 'finishing', stopped: false });
    const result = await operation.run(() => undefined);
    if (!result.ok) {
      setRetryFinish(() => () => void finish(operation));
      return setPhase({ kind: 'finishing', stopped: true });
    }
    await refresh(() => navigate(PATHS.home));
  }

  useOnce(() => {
    // Signed in from Welcome, with a fee account change to finish.
    if (shown?.kind === 'finish') void finishPending();
    else if (dev === 'waiting') void begin();
  });

  return (
    <Screen group="onboarding">
      <Shore>
        <BackLink to={PATHS.welcome} />
      </Shore>
      <Sea>
        {phase.kind === 'start' && (
          <section>
            <Title>{m.signIn.title}</Title>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void begin()}>
                {m.signIn.button}
              </button>
            </div>
            <p className="hint first-link">{m.signIn.noWallet((label) => <Link to={PATHS.create}>{label}</Link>)}</p>
            <p className="hint next-link">{m.signIn.otherDevice((label) => <Link to={PATHS.join}>{label}</Link>)}</p>
          </section>
        )}

        {phase.kind === 'unavailable' && <NetworkProblem onRetry={() => void begin()} />}

        {phase.kind === 'waiting' && (
          <section className="center">
            <Title>{m.signIn.title}</Title>
            <PasskeyPanel />
            <div className="stack">
              <button className="link" type="button" onClick={() => service.passkeyPrompt.cancel()}>
                {m.common.cancel}
              </button>
            </div>
          </section>
        )}

        {phase.kind === 'finishing' && (
          <section className="setup">
            <Title>{m.signIn.signedIn}</Title>
            <Checklist running={!phase.stopped} items={[{ key: 'fee', label: m.common.settingUpFeeAccount, state: 'now' }]} />
            {phase.stopped && (
              <div className="stack">
                <button className="btn" type="button" onClick={retryFinish}>
                  {m.common.tryAgain}
                </button>
              </div>
            )}
          </section>
        )}

        {phase.kind === 'unfinished' && (
          <section>
            <Title>{m.signIn.unfinishedTitle}</Title>
            <p className="lead">{m.signIn.unfinishedLead(fmt(phase.minimum, { minDecimals: 0 }))}</p>
            <dl className="kv">
              <dt>{m.signIn.feeAccount}</dt>
              <dd>{shortAddress(phase.feeAccount)}</dd>
              <dt>{m.signIn.receivedSoFar}</dt>
              <dd>{m.common.amountXlm(fmt(phase.received))}</dd>
            </dl>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void refresh(() => navigate(PATHS.activate))}>
                {m.signIn.continueActivation}
              </button>
            </div>
          </section>
        )}

        {phase.kind === 'other-device' && (
          <section>
            <Title>{m.signIn.otherTitle}</Title>
            <p className="lead">{m.signIn.otherLead}</p>
            <dl className="kv">
              <dt>{m.signIn.feeAccount}</dt>
              <dd>{shortAddress(phase.feeAccount)}</dd>
              <dt>{m.signIn.waitingThere}</dt>
              <dd>{m.common.amountXlm(fmt(phase.waiting))}</dd>
            </dl>
            <div className="stack">
              <button className="btn ghost" type="button" aria-haspopup="dialog" onClick={() => setMoveOut(true)}>
                {m.signIn.moveOut}
              </button>
            </div>
            <MoveOutSheet
              open={moveOut}
              onClose={() => setMoveOut(false)}
              sent={fmt(phase.movable)}
              total={fmt(phase.waiting)}
              onDone={() => void refresh(() => navigate(PATHS.welcome))}
            />
          </section>
        )}

        {phase.kind === 'no-wallet' && (
          <section>
            <Title>{m.signIn.noWalletTitle}</Title>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void begin()}>
                {m.signIn.tryAnother}
              </button>
              <Link className="btn quiet" to={PATHS.create}>
                {m.signIn.createWallet}
              </Link>
            </div>
          </section>
        )}

        {phase.kind === 'removed' && (
          <section>
            <Title>{m.signIn.removedTitle}</Title>
            <p className="notice warn">{m.signIn.removedWarn}</p>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void begin()}>
                {m.signIn.tryAnother}
              </button>
            </div>
          </section>
        )}

        {phase.kind === 'fee-key-missing' && (
          <section>
            <Title>{m.signIn.feeKeyMissing}</Title>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void begin()}>
                {m.signIn.tryAnother}
              </button>
            </div>
          </section>
        )}

        {phase.kind === 'key-unavailable' && (
          <section>
            <Title>{m.signIn.keyUnavailableTitle}</Title>
            <p className="lead">{m.signIn.keyUnavailableLead}</p>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void begin()}>
                {m.signIn.tryAnother}
              </button>
            </div>
          </section>
        )}

        {phase.kind === 'unsupported' && (
          <section>
            <Title>{m.signIn.unsupportedTitle}</Title>
            <p className="lead">{m.signIn.unsupportedLead}</p>
            <SupportedList />
          </section>
        )}
      </Sea>
    </Screen>
  );
}

function MoveOutSheet({ open, onClose, sent, total, onDone }: { open: boolean; onClose: () => void; sent: string; total: string; onDone: () => void }) {
  const m = useMessages();
  const service = useWalletService();
  const [destination, setDestination] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [unanswered, setUnanswered] = useState(false);

  // Signed by the fee key alone, so trying again simply sends again.
  async function send() {
    setBusy(true);
    const result = await service.moveOutUnfinished(destination);
    setBusy(false);
    setUnanswered(false);
    if (result.ok) {
      onClose();
      onDone();
    } else if (result.reason === 'no-answer') {
      setUnanswered(true);
    } else {
      setError(m.signIn.needG);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send();
  }

  return (
    <Sheet open={open} onClose={onClose} labelledBy="moveout-title">
      {unanswered ? (
        <div>
          <h2 id="moveout-title">{m.signIn.moveOut}</h2>
          <NetworkProblem onRetry={() => void send()} />
        </div>
      ) : (
      <form noValidate onSubmit={submit}>
        <h2 id="moveout-title">{m.signIn.moveOut}</h2>
        <p className="lead">{m.signIn.moveOutLead(sent, total)}</p>
        <div className="field">
          <label htmlFor="dest">{m.signIn.sendTo}</label>
          <input
            className="input"
            id="dest"
            placeholder={m.signIn.gAddress}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'dest-error' : undefined}
            value={destination}
            onChange={(e) => {
              setDestination(e.target.value);
              setError('');
            }}
          />
          {error && (
            <p className="error" id="dest-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="stack">
          <button className="btn" type="submit" aria-busy={busy || undefined} disabled={busy}>
            {m.signIn.sendAmount(sent)}
          </button>
          <button className="btn ghost" type="button" onClick={onClose}>
            {m.common.cancel}
          </button>
        </div>
      </form>
      )}
    </Sheet>
  );
}
