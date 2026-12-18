import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { BackLink, Brand, NetworkProblem, PasskeyPanel, Screen, Sea, Shore, Title, Trail } from '../../design/components';
import { useMessages } from '../../i18n';
import { useWalletService, useWalletState } from '../../wallet/context';
import { PATHS, TERMS_URL } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useOnce } from '../../app/useOnce';
import { useDevState } from '../../app/devState';
import { useConfirmAfterCreate } from '../../app/timing';
import type { NewPasskeyType } from '../../wallet/types';

type Phase = 'start' | 'create' | 'check' | 'failed' | 'offline' | 'fallback';

/**
 * Step 1 of 4: create the passkey, then confirm it once more (PRF check).
 * ML-DSA-87 first where the network takes it, asked for alone (a list with
 * P-256 too makes some password managers fail outright). If it makes nothing,
 * cancelled or refused (the page cannot tell which), or a passkey the wallet
 * cannot use, P-256 is the main button. Every ceremony starts from a tap.
 */
export function CreatePasskey() {
  const m = useMessages();
  const service = useWalletService();
  const { refresh } = useWalletState();
  const navigate = useNavigate();
  const dev = useDevState();
  // The 1Password hack, see CONFIRM_AFTER_CREATE_MS; `?confirmDelay=` overrides it in development.
  const confirmDelay = useConfirmAfterCreate();
  const first: NewPasskeyType = service.mlDsaPasskeysAvailable() ? 'ML-DSA-87' : 'P-256';
  const [phase, setPhase] = useState<Phase>(dev === 'failed' ? 'failed' : dev === 'ml-dsa-failed' ? 'fallback' : 'start');
  // ML-DSA-87 made nothing usable here: from now on P-256 unless "Try again".
  const [fellBack, setFellBack] = useState(dev === 'ml-dsa-failed');
  const cancelledHere = useRef(false);
  // The Terms of Use, agreed to before the first passkey: kept by nothing, so unticked each time the screen opens.
  const [agreed, setAgreed] = useState(false);
  /** The type of the passkey being made or checked. */
  const making = useRef<NewPasskeyType>(first);
  usePage(phase === 'check' || phase === 'offline' ? m.create.confirmAgain : phase === 'failed' ? m.create.failedTitle : m.create.title, phase);

  useOnce(() => {
    // Checked before starting: without PRF support, no wallet can be made here.
    void service.checkEnvironment().then((env) => {
      if (!env.supported) navigate(env.reason === 'network' ? `${PATHS.unsupported}?reason=network` : PATHS.unsupported, { replace: true });
    });
    if (dev === 'create') void create();
    if (dev === 'check') void check();
  });

  function mlDsaFailed() {
    setFellBack(true);
    setPhase('fallback');
  }

  async function create(type: NewPasskeyType = fellBack ? 'P-256' : first) {
    cancelledHere.current = false;
    making.current = type;
    setPhase('create');
    // No await before this call: the tap's user activation reaches the ceremony.
    const made = await service.createPasskey(type);
    if (!made.ok) {
      if (type === 'ML-DSA-87') mlDsaFailed();
      else if (made.reason === 'unsupported') navigate(`${PATHS.unsupported}?after=create`);
      else setPhase(cancelledHere.current ? (fellBack ? 'fallback' : 'start') : 'failed');
      return;
    }
    if (confirmDelay > 0) await new Promise((resolve) => setTimeout(resolve, confirmDelay));
    await check();
  }

  async function check() {
    setPhase('check');
    const checked = await service.confirmNewPasskey();
    if (!checked.ok) {
      // An ML-DSA-87 passkey the wallet cannot use (no PRF with it): a P-256 one may work.
      if (checked.reason === 'unsupported' && making.current === 'ML-DSA-87') mlDsaFailed();
      else if (checked.reason === 'unsupported') navigate(`${PATHS.unsupported}?after=create`);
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
            <label className="agree">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              <span className="box" aria-hidden="true">
                <svg viewBox="0 0 14 14">
                  <path d="M3 7.4 6 10.2 11 4.2" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <span>
                {m.create.agree(
                  <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">
                    {m.common.termsOfUse}
                  </a>,
                )}
              </span>
            </label>
            <div className="stack">
              <button className="btn" type="button" disabled={!agreed} onClick={() => void create()}>
                {m.create.button}
              </button>
            </div>
          </section>
        )}

        {phase === 'fallback' && (
          <section>
            <Title>{m.create.title}</Title>
            <p className="lead">{m.common.noMlDsa}</p>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void create('P-256')}>
                {m.common.useP256}
              </button>
              <button className="link" type="button" onClick={() => void create('ML-DSA-87')}>
                {m.common.tryAgain}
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
