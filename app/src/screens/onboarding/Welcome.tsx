import { useContext, useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { Brand, Manatee, NetworkLabelContext, NetworkProblem, OutIcon, PasskeyPanel, Screen, Sea, Shore, Title } from '../../design/components';
import { useMessages } from '../../i18n';
import { useWalletService, useWalletState } from '../../wallet/context';
import { PATHS, RECOVERY_TOOL_URL } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { useOnce } from '../../app/useOnce';
import { useSignIn } from './useSignIn';
import { isNetworkUnavailable } from '../../wallet/errors';
import type { SignInState } from './SignIn';

export function Welcome() {
  const m = useMessages();
  const { ready, session, creation } = useWalletState();
  const dev = useDevState();
  const service = useWalletService();
  const [elsewhere, setElsewhere] = useState(false);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const networkLabel = useContext(NetworkLabelContext);
  const signIn = useSignIn();
  usePage(m.common.brand);

  // Development: ?state=signing-in shows the passkey prompt as a tap on "Sign in" does.
  useOnce(() => {
    if (dev === 'signing-in') void begin(false);
  });

  // The passkey prompt starts inside the tap, with no screen change first.
  async function begin(resume: boolean) {
    setBusy(true);
    const next = await signIn(resume);
    if (next.kind === 'gone') return;
    setBusy(false);
    if (next.kind === 'cancelled') return;
    const state: SignInState = { shown: next };
    navigate(resume ? `${PATHS.signIn}?resume=1` : PATHS.signIn, { state });
  }

  // On a network without the wallet's contracts, there is nothing to start. An RPC server that does
  // not answer is said at once, with the way to another one, before anything is tapped.
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void service.checkEnvironment().then((env) => {
      if (live) setElsewhere(!env.supported && env.reason === 'network');
    });
    service.checkNetwork().then(
      () => live && setOffline(false),
      (error: unknown) => {
        if (live && isNetworkUnavailable(error)) setOffline(true);
      },
    );
    return () => {
      live = false;
    };
  }, [service, attempt]);

  if (ready && session) return <Navigate to={PATHS.home} replace />;
  const resume = dev ? dev === 'resume' : creation !== null && creation.stage !== 'recovery-code';

  return (
    <Screen group="onboarding" wide className="welcome">
      <Shore network={networkLabel !== null}>
        <Brand />
        {networkLabel === null && <span className="beta">{m.welcome.beta}</span>}
      </Shore>
      <Sea>
        <Manatee />
        <Title>{m.welcome.title}</Title>
        <p className="lead">{m.welcome.lead}</p>

        {busy ? (
          <div className="center">
            <PasskeyPanel />
            <div className="stack">
              <button className="link" type="button" onClick={() => service.passkeyPrompt.cancel()}>
                {m.common.cancel}
              </button>
            </div>
          </div>
        ) : offline ? (
          <NetworkProblem onRetry={() => setAttempt((n) => n + 1)} />
        ) : elsewhere ? (
          <p className="notice">
            <b>{m.unsupported.network}</b>
          </p>
        ) : resume ? (
          <div>
            <p className="notice">
              <b>{m.welcome.resumeNotice}</b>
            </p>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void begin(true)}>
                {m.welcome.continueSetup}
              </button>
              <button className="btn quiet" type="button" onClick={() => void begin(false)}>
                {m.welcome.signInOther}
              </button>
            </div>
          </div>
        ) : (
          <div>
            <div className="stack">
              <Link className="btn" to={PATHS.create}>
                {m.welcome.create}
              </Link>
              <button className="btn quiet" type="button" onClick={() => void begin(false)}>
                {m.welcome.signIn}
              </button>
              <Link className="link" to={PATHS.join}>
                {m.welcome.join}
              </Link>
              <p className="recovery-line">
                {m.welcome.recoveryTool((label) => (
                  <a href={RECOVERY_TOOL_URL} target="_blank" rel="noopener noreferrer">
                    {label}
                    <OutIcon />
                  </a>
                ))}
              </p>
            </div>
          </div>
        )}

      </Sea>
    </Screen>
  );
}
