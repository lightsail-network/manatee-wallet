import { useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router';
import { Brand, Checklist, PasskeyPanel, Screen, Sea, Shore, stepStates, Title, Trail } from '../../design/components';
import { useMessages } from '../../i18n';
import { useWalletService, useWalletState } from '../../wallet/context';
import type { SetupStep } from '../../wallet/types';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { isNetworkUnavailable } from '../../wallet/errors';
import { useOnce } from '../../app/useOnce';

const STEPS: readonly SetupStep[] = ['account', 'check', 'fee-account', 'move'];

export type SetupPhase =
  | { kind: 'idle' }
  | { kind: 'running'; step: SetupStep }
  | { kind: 'done' }
  | { kind: 'failed'; step: SetupStep };

/** Runs setup and follows its steps. */
export function useSetupRun(initial: SetupPhase = { kind: 'idle' }): { phase: SetupPhase; run: () => Promise<void> } {
  const service = useWalletService();
  const [phase, setPhase] = useState<SetupPhase>(initial);
  async function run() {
    setPhase({ kind: 'running', step: 'account' });
    let current: SetupStep = 'account';
    let outcome: Awaited<ReturnType<typeof service.runSetup>>;
    try {
      outcome = await service.runSetup((step) => {
        current = step;
        setPhase({ kind: 'running', step });
      });
    } catch (error) {
      // The network went away: stopped where it was, Try again goes on from there.
      if (!isNetworkUnavailable(error)) throw error;
      outcome = { ok: false, stoppedAt: current };
    }
    if (outcome.ok) setPhase({ kind: 'done' });
    else setPhase({ kind: 'failed', step: outcome.stoppedAt });
  }
  return { phase, run };
}

/** Setup's checklist; the passkey panel when a step asks for the passkey; Try again when it stopped. */
export function SetupSteps({ phase, onRetry }: { phase: Exclude<SetupPhase, { kind: 'idle' }>; onRetry: () => void }) {
  const m = useMessages();
  const { passkeyPrompt } = useWalletService();
  const prompt = useSyncExternalStore(
    (listener) => passkeyPrompt.subscribe(listener),
    () => passkeyPrompt.state(),
  );
  const states = stepStates(STEPS, phase.kind === 'done' ? 'all-done' : phase.step);
  return (
    <>
      <Checklist running={phase.kind === 'running'} items={STEPS.map((step) => ({ key: step, label: m.setup.steps[step], state: states[step] }))} />
      {phase.kind === 'running' && prompt.waiting && <PasskeyPanel />}
      {phase.kind === 'failed' && (
        <div className="stack">
          <button className="btn" type="button" onClick={onRetry}>
            {m.common.tryAgain}
          </button>
        </div>
      )}
    </>
  );
}

/** Step 4 of 4: deploy, check, set up the fee account, move the XLM in. */
export function SettingUp() {
  const m = useMessages();
  const { refresh } = useWalletState();
  const navigate = useNavigate();
  const { phase, run } = useSetupRun({ kind: 'running', step: 'account' });
  const titles = { idle: m.setup.running, running: m.setup.running, done: m.setup.done, failed: m.setup.failed };
  usePage(titles[phase.kind], phase.kind);

  useOnce(() => void run());

  return (
    <Screen group="onboarding">
      <Shore>
        <Brand />
        <Trail step={4} />
      </Shore>
      <Sea className="setup">
        <div>
          <Title>{titles[phase.kind]}</Title>
          {phase.kind === 'running' && <p className="lead">{m.setup.keepOpen}</p>}
          {phase.kind === 'failed' && <p className="lead">{m.setup.safe}</p>}
          {phase.kind !== 'idle' && <SetupSteps phase={phase} onRetry={() => void run()} />}
          {phase.kind === 'done' && (
            <div className="stack">
              <button
                className="btn"
                type="button"
                onClick={() => {
                  void refresh(() => navigate(PATHS.ready));
                }}
              >
                {m.setup.seeWallet}
              </button>
            </div>
          )}
        </div>
      </Sea>
    </Screen>
  );
}
