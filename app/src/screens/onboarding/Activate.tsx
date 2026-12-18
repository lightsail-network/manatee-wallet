import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Address, Brand, Bubbles, CopyButton, NetworkProblem, QrCode, Screen, Sea, Shore, Title, Trail } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import { useWalletService, useWalletState } from '../../wallet/context';
import type { ActivationStatus } from '../../wallet/types';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useRead } from '../../app/useRead';
import { useTiming } from '../../app/timing';
import { useNetworkId } from '../../app/network';
import { SetupSteps, useSetupRun } from './SettingUp';

const JUST_NOW_MS = 5 * 60 * 1000;
const TWO = { maxDecimals: 2 };

/** Step 3 of 4: the fee account address, waiting for at least 5 XLM. Setup then starts by itself. */
export function Activate() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const service = useWalletService();
  const { refresh } = useWalletState();
  const { pollMs } = useTiming();
  const navigate = useNavigate();
  const testnet = useNetworkId() !== 'mainnet';
  const { read, value: status, retry } = useRead<ActivationStatus>(() => service.getActivation(), [service], {
    pollMs,
    keepPolling: (next) => next.state !== 'arrived',
  });
  const arrived = status?.state === 'arrived' ? status : null;
  const automatic = arrived !== null && !arrived.setupNeedsYou;
  const setup = useSetupRun();
  const [asking, setAsking] = useState<'idle' | 'busy' | 'failed'>('idle');
  usePage(arrived ? m.activate.arrivedTitle : m.activate.title, arrived ? (automatic ? `arrived-${setup.phase.kind}` : 'arrived') : 'waiting');

  // Once the XLM is in, setup starts by itself unless it needs the passkey or the recovery code.
  const started = useRef(false);
  useEffect(() => {
    if (!automatic || started.current) return;
    started.current = true;
    void setup.run();
  }, [automatic, setup]);

  useEffect(() => {
    if (setup.phase.kind === 'done') void refresh(() => navigate(PATHS.ready, { replace: true }));
  }, [setup.phase.kind, refresh, navigate]);

  async function getTestXlm() {
    setAsking('busy');
    const result = await service.getTestXlm();
    setAsking(result.ok ? 'idle' : 'failed');
    if (result.ok) retry();
  }

  return (
    <Screen group="onboarding" wide>
      <Shore>
        <Brand />
        <Trail step={setup.phase.kind === 'idle' ? 3 : 4} />
      </Shore>
      <Sea>
        {read.state === 'unavailable' && <NetworkProblem onRetry={retry} />}

        {read.state !== 'unavailable' && status && status.state !== 'arrived' && (
          <div className="two">
            <Title>{m.activate.title}</Title>
            <p className="lead">{testnet ? m.activate.testLead : m.activate.lead}</p>

            {status.state === 'waiting' ? (
              <p className="status" role="status">
                <Bubbles />
                <span>{m.activate.waiting}</span>
              </p>
            ) : (
              <p className="status part" role="status">
                {m.activate.partial(fmt(status.received), fmt(status.minimum - status.received))}
              </p>
            )}

            <div className="fee-addr">
              <QrCode value={status.feeAccount} />
              <Address value={status.feeAccount} label={m.activate.feeAddressLabel} />
              <CopyButton className="btn quiet" text={status.feeAccount} label={m.common.copyAddress} />
            </div>

            <div className="min">
              <span>{m.activate.sendAtLeast}</span>
              <b>{m.common.amountXlm(fmt(status.minimum, { minDecimals: 0 }))}</b>
            </div>
            {testnet ? (
              <p className="notice warn under-min">{m.activate.testHint}</p>
            ) : (
              <>
                <p className="hint under-min">{m.activate.exchangeHint}</p>
                <p className="hint under-min">{m.activate.startSmall}</p>
              </>
            )}
            {service.canGetTestXlm && status.state === 'waiting' && (
              <div className="stack test-xlm">
                <button className="btn ghost" type="button" aria-busy={asking === 'busy' || undefined} disabled={asking === 'busy'} onClick={() => void getTestXlm()}>
                  {m.activate.getTestXlm}
                </button>
                {asking === 'failed' && (
                  <p className="error" role="alert">
                    {m.activate.testXlmFailed}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {read.state !== 'unavailable' && arrived && (
          <div className="setup">
            <Title>{m.activate.arrivedTitle}</Title>
            <p className="lead">{m.activate.arrivedLead}</p>
            <p className="status got" role="status">
              <span className="tick" aria-hidden="true">
                <svg viewBox="0 0 16 16">
                  <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="#0f4c5c" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <span>
                {m.activate.arrived(fmt(arrived.received, TWO))}
                {Date.now() - arrived.arrivedAt < JUST_NOW_MS && <small>{m.activate.justNow}</small>}
              </span>
            </p>
            <dl className="kv">
              <dt>{m.activate.intoWallet}</dt>
              <dd>{m.common.approx(fmt(arrived.intoWallet, TWO))}</dd>
            </dl>
            <p className="hint under-kv">{m.activate.rest}</p>
            {automatic ? (
              setup.phase.kind !== 'idle' && (
                <>
                  {setup.phase.kind === 'failed' && (
                    <p className="notice" role="alert">
                      <b>{m.setup.failed}</b>
                      {m.setup.safe}
                    </p>
                  )}
                  <SetupSteps phase={setup.phase} onRetry={() => void setup.run()} />
                </>
              )
            ) : (
              <div className="stack">
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    void refresh(() => navigate(PATHS.settingUp));
                  }}
                >
                  {m.activate.setUp}
                </button>
              </div>
            )}
          </div>
        )}
      </Sea>
    </Screen>
  );
}
