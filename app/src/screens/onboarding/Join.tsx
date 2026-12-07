import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { shortAddress } from '../../lib/address';
import { requestFitsQr } from '../../lib/addRequest';
import { Address, BackLink, Bed, CopyButton, Dive, DoneMark, NetworkProblem, PasskeyPanel, QrCode, Screen, Title, WaitingPanel } from '../../design/components';
import { useMessages } from '../../i18n';
import { useWalletService, useWalletState } from '../../wallet/context';
import { useAutoScan, useScanner } from '../../device/scanner';
import type { JoinResult, NewPasskeyType, PairingInfo } from '../../wallet/types';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useOnce } from '../../app/useOnce';
import { useDevState } from '../../app/devState';
import { PasskeyType } from '../settings/PasskeyType';

type Phase =
  | { kind: 'scan'; error: 'address' | 'not-a-code' | 'other-network' | null }
  | { kind: 'create'; pairing: PairingInfo }
  | { kind: 'creating'; pairing: PairingInfo }
  | { kind: 'request'; request: string }
  | { kind: 'done'; result: JoinResult };

/** The new device's side of adding a passkey on another device. */
export function Join() {
  const m = useMessages();
  const service = useWalletService();
  const scanner = useScanner();
  const { refresh } = useWalletState();
  const navigate = useNavigate();
  const dev = useDevState();
  const [phase, setPhase] = useState<Phase>({ kind: 'scan', error: null });
  const [copyFailed, setCopyFailed] = useState(false);
  const [code, setCode] = useState('');
  const [type, setType] = useState<NewPasskeyType>(dev === 'ml-dsa-failed' ? 'ML-DSA-87' : 'P-256');
  // An ML-DSA-87 attempt that did not make a passkey: offer P-256 instead.
  const [mlDsaFailed, setMlDsaFailed] = useState(dev === 'ml-dsa-failed');
  const titles = { scan: m.join.title, create: m.join.createTitle, creating: m.join.createTitle, request: m.join.requestTitle, done: m.join.doneTitle };
  usePage(titles[phase.kind], phase.kind === 'scan' ? `scan-${phase.error ?? ''}` : phase.kind);

  async function read(text: string): Promise<PairingInfo | null> {
    const result = await service.readPairingCode(text);
    if (result.ok) {
      setPhase({ kind: 'create', pairing: result.pairing });
      return result.pairing;
    }
    if (result.reason !== 'empty') setPhase({ kind: 'scan', error: result.reason });
    else document.getElementById('code')?.focus();
    return null;
  }

  async function scan(auto = false): Promise<PairingInfo | null> {
    const text = await scanner.scan('pairing-code', { auto });
    if (!text) return null;
    setCode(text);
    return read(text);
  }

  // Development: ?state=bad-code|create|ml-dsa-failed|creating opens that step (the dev
  // page confirms the passkey for the later ones).
  useOnce(() => {
    if (dev === 'bad-code') {
      void scanner.scan('pairing-code').then((text) => {
        const address = text?.split(':')[3] ?? '';
        setCode(address);
        void read(address);
      });
    }
    if (dev === 'create' || dev === 'ml-dsa-failed') void scan();
    if (dev === 'creating') {
      void scan().then((pairing) => {
        if (pairing) void createPasskey(pairing);
      });
    }
  });

  // Scanning is this step's main action: the camera comes up on entry, not after a failed scan.
  useAutoScan(phase.kind === 'scan' && phase.error === null, () => void scan(true));

  async function createPasskey(pairing: PairingInfo, as: NewPasskeyType = type) {
    setPhase({ kind: 'creating', pairing });
    setMlDsaFailed(false);
    const outcome = await service.createJoinRequest(pairing, as);
    if (outcome.ok) setPhase({ kind: 'request', request: outcome.request });
    // Cancelled or refused, the page cannot tell which: back to this step, with P-256 one tap away.
    else if (as === 'ML-DSA-87') {
      setMlDsaFailed(true);
      setPhase({ kind: 'create', pairing });
    } else if (outcome.reason === 'unsupported') navigate(`${PATHS.unsupported}?after=join`);
    else setPhase({ kind: 'create', pairing });
  }

  // Waiting for the other device: moves on by itself.
  const request = phase.kind === 'request' ? phase.request : null;
  const [waitStopped, setWaitStopped] = useState(false);
  const [waitAttempt, setWaitAttempt] = useState(0);
  useEffect(() => {
    if (!request) return;
    const abort = new AbortController();
    setWaitStopped(false);
    service.waitForJoin(abort.signal).then(
      (result) => setPhase({ kind: 'done', result }),
      () => {
        // Stopped for another reason than leaving: say so, with a way to wait again, never a wait without end.
        if (!abort.signal.aborted) setWaitStopped(true);
      },
    );
    return () => abort.abort();
  }, [request, service, waitAttempt]);

  return (
    <Screen group="settings">
      <Dive>
        <BackLink to={PATHS.welcome} />
      </Dive>
      <Bed>
        {phase.kind === 'scan' && phase.error !== 'address' && (
          <section>
            <p className="steps">{m.common.stepOf(1, 3)}</p>
            <Title>{m.join.title}</Title>
            <p className="lead">{m.join.lead}</p>
            <button className="scanner" type="button" onClick={() => void scan()}>
              <p>{m.join.scanner}</p>
            </button>
            <p className="or">{m.common.or}</p>
            <div className="field">
              <label htmlFor="code">{m.join.pasteLabel}</label>
              <textarea
                className="input"
                id="code"
                rows={3}
                placeholder="MANATEE-PAIR-1.…"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={phase.error ? true : undefined}
                aria-describedby={phase.error ? 'code-error' : undefined}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              {(phase.error === 'not-a-code' || phase.error === 'other-network') && (
                <p className="error" id="code-error" role="alert">
                  {phase.error === 'other-network' ? m.join.otherNetwork : m.join.notACode}
                </p>
              )}
            </div>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void read(code)}>
                {m.join.continue}
              </button>
            </div>
          </section>
        )}

        {phase.kind === 'scan' && phase.error === 'address' && (
          <section>
            <p className="steps">{m.common.stepOf(1, 3)}</p>
            <Title>{m.join.title}</Title>
            <div className="field">
              <label htmlFor="code-bad">{m.join.pasteLabel}</label>
              <textarea
                className="input"
                id="code-bad"
                rows={3}
                aria-invalid
                aria-describedby="code-error"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <p className="error" id="code-error" role="alert">
                {m.join.isAddress}
              </p>
            </div>
            <div className="stack">
              <button className="btn" type="button" onClick={() => setPhase({ kind: 'scan', error: null })}>
                {m.join.scanInstead}
              </button>
            </div>
          </section>
        )}

        {phase.kind === 'create' && (
          <section>
            <p className="steps">{m.common.stepOf(2, 3)}</p>
            <Title>{m.join.createTitle}</Title>
            <p className="lead">{m.join.createLead}</p>
            <Address value={phase.pairing.walletAddress} />
            {service.mlDsaPasskeysAvailable() && (
              <PasskeyType
                value={type}
                onChange={(next) => {
                  setType(next);
                  setMlDsaFailed(false);
                }}
              />
            )}
            <div className="stack">
              <button className="btn" type="button" onClick={() => void createPasskey(phase.pairing)}>
                {m.join.createButton}
              </button>
              {mlDsaFailed && type === 'ML-DSA-87' && (
                <button
                  className="btn ghost"
                  type="button"
                  onClick={() => {
                    setType('P-256');
                    void createPasskey(phase.pairing, 'P-256');
                  }}
                >
                  {m.common.useP256}
                </button>
              )}
              <button
                className="link center"
                type="button"
                onClick={() => {
                  setCode('');
                  setPhase({ kind: 'scan', error: null });
                }}
              >
                {m.join.notMine}
              </button>
            </div>
          </section>
        )}

        {phase.kind === 'creating' && (
          <section>
            <p className="steps">{m.common.stepOf(2, 3)}</p>
            <Title>{m.join.createTitle}</Title>
            <PasskeyPanel />
          </section>
        )}

        {phase.kind === 'request' && (
          <section className="two">
            <p className="steps">{m.common.stepOf(3, 3)}</p>
            {requestFitsQr(phase.request) ? (
              <>
                <Title>{m.join.requestTitle}</Title>
                <div className="qr-block aside">
                  <QrCode value={phase.request} />
                  <CopyButton text={phase.request} label={m.join.copyRequest} />
                </div>
              </>
            ) : (
              <>
                {/* An ML-DSA passkey's request (about 10,000 characters) is too long for a QR code: copy and paste only. */}
                <Title>{m.join.copyTitle}</Title>
                <div className="stack aside">
                  <CopyButton className="btn" text={phase.request} label={m.join.copyRequest} onResult={(copied) => setCopyFailed(!copied)} />
                  {/* The clipboard refused: the request to select and copy by hand. */}
                  {copyFailed && <textarea className="input" readOnly rows={6} aria-label={m.join.copyTitle} value={phase.request} onFocus={(e) => e.currentTarget.select()} />}
                </div>
              </>
            )}
            {waitStopped ? <NetworkProblem onRetry={() => setWaitAttempt((n) => n + 1)} /> : <WaitingPanel title={m.join.waitingTitle} line={m.join.waitingLine} />}
          </section>
        )}

        {phase.kind === 'done' && (
          <section>
            <DoneMark />
            <Title>{m.join.doneTitle}</Title>
            <p className="lead">{m.join.doneLead}</p>
            <dl className="kv">
              <dt>{m.join.passkey}</dt>
              <dd>{phase.result.passkey.name}</dd>
              <dt>{m.join.protection}</dt>
              <dd>{phase.result.passkey.protection === 'post-quantum' ? m.common.postQuantum : m.common.standard}</dd>
              <dt>{m.join.wallet}</dt>
              <dd>{shortAddress(phase.result.walletAddress)}</dd>
            </dl>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void refresh(() => navigate(PATHS.home))}>
                {m.common.openMyWallet}
              </button>
            </div>
          </section>
        )}
      </Bed>
    </Screen>
  );
}

