import { useEffect, useRef, useState } from 'react';
import { FeeShort } from '../../app/FeeShort';
import { Link } from 'react-router';
import { checkPasskeyName } from '../../lib/names';
import { BackLink, Bed, Checklist, CopyButton, Dive, DoneMark, NetworkProblem, PasskeyPanel, QrCode, Screen, stepStates, Title, WalletTag } from '../../design/components';
import { useMessages, type Messages } from '../../i18n';
import { useSession, useWalletService } from '../../wallet/context';
import { ScanBox, useAutoScan, useScanner } from '../../device/scanner';
import type { AddRequestCheck, AddStep, RequestCheckItem } from '../../wallet/types';
import { PATHS } from '../../app/paths';
import { isNetworkUnavailable } from '../../wallet/errors';
import { usePage } from '../../app/usePage';
import { useOnce } from '../../app/useOnce';
import { useDevState } from '../../app/devState';
import { levelLabel } from './levels';
import { useOperation } from './useOperation';
import { StoppedActions } from './StoppedActions';
import { PreparationProblem } from '../../app/PreparationProblem';
import { usePrepared } from '../../app/usePrepared';

type Checked = Extract<AddRequestCheck, { ok: true }>;

type Phase =
  | { kind: 'code' }
  | { kind: 'scan'; error: boolean }
  | { kind: 'check'; result: Checked }
  | { kind: 'confirm'; result: Checked }
  | { kind: 'progress' }
  | { kind: 'done' }
  | { kind: 'failed'; checks: RequestCheckItem[] }
  | { kind: 'already' }
  | { kind: 'unavailable'; request: string };

const STEPS = ['fee-account', 'add'] as const;

/** The existing device's side of adding a passkey on another device. */
export function PairDevice() {
  const m = useMessages();
  const service = useWalletService();
  const session = useSession();
  const scanner = useScanner();
  const dev = useDevState();
  const [phase, setPhase] = useState<Phase>({ kind: 'code' });
  const [pairingCode, setPairingCode] = useState('');
  const [request, setRequest] = useState('');
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState('');
  const op = useOperation<AddStep>();
  const stopped = op.state.kind === 'stopped';
  usePage(titleFor(m, phase, name, stopped), `${phase.kind}${stopped ? '-stopped' : ''}`);

  // Refs too, so a step started right after another sees the new values.
  const pairingCodeRef = useRef('');
  const nameRef = useRef('');

  async function newCode() {
    setRequest('');
    const code = await service.createPairingCode();
    pairingCodeRef.current = code;
    setPairingCode(code);
    setPhase({ kind: 'code' });
  }

  // The code counts only while it is shown here.
  useEffect(() => () => service.forgetPairingCode(), [service]);

  useOnce(() => {
    void newCode().then(() => {
      // Development: ?state=scan|check|confirm opens that step (the dev page
      // confirms the passkey for the ones after it).
      if (dev === 'scan') setPhase({ kind: 'scan', error: false });
      if (dev === 'check' || dev === 'confirm') void scan(dev === 'confirm');
    });
  });

  async function check(text: string, code = pairingCodeRef.current): Promise<Checked | null> {
    let result: AddRequestCheck;
    try {
      result = await service.checkAddRequest(code, text);
    } catch (error) {
      if (!isNetworkUnavailable(error)) throw error;
      setPhase({ kind: 'unavailable', request: text });
      return null;
    }
    if (result.ok) {
      setName(result.suggestedName);
      nameRef.current = result.suggestedName;
      setPhase({ kind: 'check', result });
      return result;
    }
    if (result.reason === 'failed-checks') {
      setPhase({ kind: 'failed', checks: result.checks });
    } else if (result.reason === 'already-added') {
      setPhase({ kind: 'already' });
    } else {
      setPhase({ kind: 'scan', error: true });
    }
    return null;
  }

  async function scan(thenConfirm = false, auto = false) {
    const text = await scanner.scan('add-request', { auto });
    if (!text) return;
    setRequest(text);
    const result = await check(text);
    if (thenConfirm && result) devConfirm.current = true;
  }

  // Scanning is this step's main action: the camera comes up on entry, not after a request that did not check out.
  useAutoScan(phase.kind === 'scan' && !phase.error, () => void scan(false, true));

  // Prepared while the checks and the name show; the tap starts the passkey prompt at once.
  const typed = checkPasskeyName(name);
  const prepared = usePrepared(phase.kind === 'check' && typed.ok ? { kind: 'approve-request', request, name: typed.name } : null, 400);

  // Development: ?state=confirm confirms as soon as the approval is prepared.
  const devConfirm = useRef(false);
  useEffect(() => {
    if (devConfirm.current && phase.kind === 'check' && prepared.ready) {
      devConfirm.current = false;
      confirm(phase.result);
    }
  });

  function confirm(result: Checked, requestText = request) {
    const named = checkPasskeyName(nameRef.current);
    if (!named.ok) {
      setNameError(named.reason === 'empty' ? m.common.nameEmpty : m.common.nameTooLong);
      document.getElementById('pair-name')?.focus();
      return;
    }
    if (!prepared.ready) return;
    const approving = service.approveAddRequest(requestText, named.name);
    setPhase({ kind: 'confirm', result });
    void approving.then(async (approved) => {
      if (!approved.ok) return setPhase(approved.reason === 'network' ? { kind: 'unavailable', request: requestText } : { kind: 'check', result });
      setPhase({ kind: 'progress' });
      const outcome = await op.run(approved.value);
      if (outcome?.ok) setPhase({ kind: 'done' });
    });
  }

  const labels: Record<AddStep, string> = { 'fee-account': m.common.settingUpFeeAccount, add: m.common.addingPasskeyToWallet };
  const current = op.state.kind === 'running' || op.state.kind === 'stopped' ? op.state.step : 'fee-account';

  return (
    <Screen group="settings">
      <Dive>
        <BackLink to={PATHS.addPasskey} label={m.pair.back} />
      </Dive>
      <Bed>
        {phase.kind === 'unavailable' && <NetworkProblem onRetry={() => void check(phase.request)} />}

        {phase.kind === 'code' && (
          <section className="two">
            <p className="steps">{m.common.stepOf(1, 3)}</p>
            <Title>{m.pair.codeTitle}</Title>
            <p className="lead">{m.pair.codeLead}</p>
            <div className="qr-block aside">
              {pairingCode && <QrCode value={pairingCode} />}
              <WalletTag address={session.address} />
              <CopyButton text={pairingCode} label={m.pair.copyCode} />
            </div>
            <div className="stack">
              <button className="btn" type="button" onClick={() => setPhase({ kind: 'scan', error: false })}>
                {m.pair.scanRequest}
              </button>
            </div>
          </section>
        )}

        {phase.kind === 'scan' && (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void check(request);
            }}
          >
            <p className="steps">{m.common.stepOf(2, 3)}</p>
            <Title>{m.pair.scanTitle}</Title>
            <p className="lead">{m.pair.scanLead}</p>
            <ScanBox purpose="add-request" hint={m.pair.scanner} onStart={() => void scan()} />
            <p className="or">{m.common.or}</p>
            <div className="field">
              <label htmlFor="req">{m.pair.pasteLabel}</label>
              <textarea
                className="input"
                id="req"
                rows={3}
                placeholder="MANATEE-ADD-…"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={phase.error || undefined}
                aria-describedby={phase.error ? 'req-error' : undefined}
                value={request}
                onChange={(e) => setRequest(e.target.value)}
              />
              {phase.error && (
                <p className="error" id="req-error" role="alert">
                  {m.pair.notARequest}
                </p>
              )}
            </div>
            <div className="stack">
              <button className="btn" type="submit">
                {m.pair.check}
              </button>
              <button className="link center" type="button" onClick={() => setPhase({ kind: 'code' })}>
                {m.pair.showCodeAgain}
              </button>
            </div>
          </form>
        )}

        {phase.kind === 'check' && (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              confirm(phase.result);
            }}
          >
            <p className="steps">{m.common.stepOf(3, 3)}</p>
            <Title>{m.pair.checksOut}</Title>
            <Checks m={m} checks={phase.result.checks} />
            <div className="field spaced">
              <label htmlFor="pair-name">{m.pair.nameLabel}</label>
              <input
                className="input"
                id="pair-name"
                autoComplete="off"
                aria-describedby="pair-name-hint pair-name-error"
                aria-invalid={nameError ? true : undefined}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  nameRef.current = e.target.value;
                  setNameError('');
                }}
              />
              <p className="hint" id="pair-name-hint">
                {m.common.namesArePublic}
              </p>
              {nameError && (
                <p className="error" id="pair-name-error" role="alert">
                  {nameError}
                </p>
              )}
            </div>
            <dl className="kv">
              <dt>{m.pair.protection}</dt>
              <dd>{levelLabel(m, phase.result.protection)}</dd>
              <dt>{m.pair.confirmWith}</dt>
              <dd>{phase.result.confirmWith}</dd>
            </dl>
            {(prepared.state === 'unavailable' || prepared.state === 'refused') && <PreparationProblem problem={prepared.problem} refused={prepared.state === 'refused'} onRetry={prepared.retry} />}
            {prepared.state === 'fee-short' && <FeeShort />}
            <div className="stack">
              <button className="btn" type="submit" aria-busy={(typed.ok && !prepared.ready) || undefined} aria-disabled={(typed.ok && !prepared.ready) || undefined}>
                {m.passkey.confirmButton}
              </button>
              <Link className="link center" to={PATHS.settings}>
                {m.pair.doNotAdd}
              </Link>
            </div>
          </form>
        )}

        {phase.kind === 'confirm' && (
          <section>
            <p className="steps">{m.common.stepOf(3, 3)}</p>
            <Title>{m.addPasskey.adding(name)}</Title>
            <PasskeyPanel />
          </section>
        )}

        {phase.kind === 'progress' && (
          <section>
            <Title>{stopped ? m.addPasskey.stopped(name) : m.addPasskey.adding(name)}</Title>
            <Checklist running={!stopped} items={STEPS.map((step) => ({ key: step, label: labels[step], state: stepStates(STEPS, current)[step] }))} />
            {stopped && (
              <StoppedActions
                retry={op.retry}
                gone={op.state.kind === 'stopped' && op.state.gone === true}
                onTryAgain={() =>
                  void op.run().then((outcome) => {
                    if (outcome?.ok) setPhase({ kind: 'done' });
                  })
                }
              />
            )}
          </section>
        )}

        {phase.kind === 'done' && (
          <section>
            <DoneMark />
            <Title>{m.addPasskey.added(name)}</Title>
            <p className="lead">{m.pair.addedLead}</p>
            <div className="stack">
              <Link className="btn" to={PATHS.settings}>
                {m.common.backToSettings}
              </Link>
            </div>
          </section>
        )}

        {phase.kind === 'already' && (
          <section>
            <Title>{m.pair.failedTitle}</Title>
            <p className="lead">{m.pair.alreadyAdded}</p>
            <div className="stack">
              <Link className="btn" to={PATHS.settings}>
                {m.common.backToSettings}
              </Link>
            </div>
          </section>
        )}

        {phase.kind === 'failed' && (
          <section>
            <Title>{m.pair.failedTitle}</Title>
            <p className="lead">{m.pair.failedLead}</p>
            <Checks m={m} checks={phase.checks} />
            <p className="notice warn spaced">{m.pair.failedWarn}</p>
            <div className="stack">
              <button className="btn" type="button" onClick={() => void newCode()}>
                {m.pair.startAgain}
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

function titleFor(m: Messages, phase: Phase, name: string, stopped: boolean): string {
  switch (phase.kind) {
    case 'code':
      return m.pair.codeTitle;
    case 'scan':
      return m.pair.scanTitle;
    case 'check':
      return m.pair.checksOut;
    case 'confirm':
      return m.addPasskey.adding(name);
    case 'progress':
      return stopped ? m.addPasskey.stopped(name) : m.addPasskey.adding(name);
    case 'done':
      return m.addPasskey.added(name);
    case 'failed':
    case 'already':
      return m.pair.failedTitle;
    case 'unavailable':
      return m.pair.scanTitle;
  }
}

/** What was checked about the add request, each with a tick or a cross. */
function Checks({ m, checks }: { m: Messages; checks: RequestCheckItem[] }) {
  return (
    <ul className="checks">
      {checks.map((item) => {
        if (item.id === 'origin') {
          return item.ok ? (
            <li key="origin">
              <span>
                <b>{m.pair.checks.origin}</b>
              </span>
            </li>
          ) : (
            <li key="origin" className="fail">
              <span>
                <b>{m.pair.checks.originFailed}</b>
                <span>{m.pair.checks.originDetail(item.origin)}</span>
              </span>
            </li>
          );
        }
        const label = item.id === 'pairing' ? (item.ok ? m.pair.checks.pairing : m.pair.checks.pairingFailed) : item.ok ? m.pair.checks.verified : m.pair.checks.verifiedFailed;
        return (
          <li key={item.id} className={item.ok ? undefined : 'fail'}>
            <span>
              <b>{label}</b>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
