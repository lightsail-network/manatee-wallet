import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { BackLink, Brand, NetworkProblem, PasskeyPanel, Screen, Sea, Shore, Title, Trail } from '../../design/components';
import { useMessages } from '../../i18n';
import { useWalletService, useWalletState } from '../../wallet/context';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useOnce } from '../../app/useOnce';
import { useDevState } from '../../app/devState';

type Phase = 'start' | 'create' | 'check' | 'failed' | 'offline';

/** Step 1 of 4: create the passkey, then confirm it once more (PRF check). */
export function CreatePasskey() {
  const m = useMessages();
  const service = useWalletService();
  const { refresh } = useWalletState();
  const navigate = useNavigate();
  const dev = useDevState();
  const [phase, setPhase] = useState<Phase>(dev === 'failed' ? 'failed' : 'start');
  const cancelledHere = useRef(false);
  usePage(phase === 'check' || phase === 'offline' ? m.create.confirmAgain : phase === 'failed' ? m.create.failedTitle : m.create.title, phase);

  useOnce(() => {
    // Checked before starting: without PRF support, no wallet can be made here.
    void service.checkEnvironment().then((env) => {
      if (!env.supported) navigate(env.reason === 'network' ? `${PATHS.unsupported}?reason=network` : PATHS.unsupported, { replace: true });
    });
    if (dev === 'create') void create();
    if (dev === 'check') void check();
  });

  async function create() {
    cancelledHere.current = false;
    setPhase('create');
    const made = await service.createPasskey();
    if (!made.ok) {
      if (made.reason === 'unsupported') navigate(`${PATHS.unsupported}?after=create`);
      else setPhase(cancelledHere.current ? 'start' : 'failed');
      return;
    }
    await check();
  }

  async function check() {
    setPhase('check');
    const checked = await service.confirmNewPasskey();
    if (!checked.ok) {
      if (checked.reason === 'unsupported') navigate(`${PATHS.unsupported}?after=create`);
      // The passkey exists: only its check waits for the network.
      else if (checked.reason === 'network') setPhase('offline');
      else setPhase('failed');
      return;
    }
    await refresh(() => navigate(PATHS.recoveryCode));
  }

  const waiting = phase === 'create' || phase === 'check';
  return (
    <Screen group="onboarding">
      <Shore>
        {waiting ? <Brand /> : <BackLink to={PATHS.welcome} />}
        <Trail step={1} />
      </Shore>
      <Sea>
        {phase === 'start' && (
          <section>
            <Title>{m.create.title}</Title>
            <p className="lead">{m.create.lead}</p>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void create()}>
                {m.create.button}
              </button>
            </div>
          </section>
        )}

        {phase === 'create' && (
          <section className="center">
            <Title>{m.create.title}</Title>
            <PasskeyPanel />
            <div className="stack">
              <button
                className="link"
                type="button"
                onClick={() => {
                  cancelledHere.current = true;
                  service.passkeyPrompt.cancel();
                }}
              >
                {m.common.cancel}
              </button>
            </div>
          </section>
        )}

        {phase === 'offline' && (
          <section>
            <Title>{m.create.confirmAgain}</Title>
            <NetworkProblem onRetry={() => void check()} />
          </section>
        )}

        {phase === 'check' && (
          <section className="center">
            <Title>{m.create.confirmAgain}</Title>
            <PasskeyPanel />
          </section>
        )}

        {phase === 'failed' && (
          <section>
            <Title>{m.create.failedTitle}</Title>
            <p className="lead">{m.create.failedLead}</p>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void create()}>
                {m.create.button}
              </button>
              <Link className="link" to={PATHS.welcome}>
                {m.create.backToStart}
              </Link>
            </div>
          </section>
        )}
      </Sea>
    </Screen>
  );
}
