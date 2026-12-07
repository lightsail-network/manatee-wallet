// The passkey log on screen while ?debug is on: a small "Log" button in a
// corner, and a panel with the log, Copy, Clear and a passkey self-test.
// English only: a developer tool.

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useWalletService } from '../wallet/context';
import { clearLog, debugOn, formatLog, logVersion, setDebug, subscribeLog } from './passkeyLog';

const ROUNDS = 3;

export function DebugTools() {
  useSyncExternalStore(subscribeLog, logVersion);
  if (!debugOn()) return null;
  return <DebugPanel />;
}

interface SelfTest {
  withPrf: boolean;
  outcomes: string[];
  running: boolean;
}

/** "with PRF: 2 ok, 1 failed: NotAllowedError" */
function summary(test: SelfTest): string {
  const counts = new Map<string, number>();
  for (const o of test.outcomes) counts.set(o, (counts.get(o) ?? 0) + 1);
  const parts = [...counts].map(([outcome, n]) => `${n} ${outcome}`);
  return `${test.withPrf ? 'with' : 'without'} PRF: ${parts.join(', ') || 'nothing yet'}`;
}

function DebugPanel() {
  const service = useWalletService();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState('');
  const [test, setTest] = useState<SelfTest | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  /** One signature; called straight from the tap, so the passkey prompt starts inside it. */
  function sign(withPrf: boolean, before: string[]) {
    const probe = service.debugProbe?.(withPrf);
    if (!probe) return;
    setTest({ withPrf, outcomes: before, running: true });
    void probe.then(
      (outcome) => setTest({ withPrf, outcomes: [...before, outcome], running: false }),
      (error: unknown) => setTest({ withPrf, outcomes: [...before, `failed: ${error instanceof Error ? error.name : 'error'}`], running: false }),
    );
  }

  if (!open) {
    return (
      <button className="debug-button" type="button" onClick={() => setOpen(true)}>
        Log
      </button>
    );
  }
  const text = formatLog();
  const done = test ? test.outcomes.length : 0;
  return (
    <section className="debug-sheet" role="dialog" aria-label="Passkey log">
      <div className="debug-row">
        <h2>Passkey log</h2>
        <button
          type="button"
          onClick={() => {
            if (!navigator.clipboard) return setCopied('Could not copy');
            void navigator.clipboard.writeText(text).then(
              () => setCopied('Copied'),
              () => setCopied('Could not copy'),
            );
          }}
        >
          Copy
        </button>
        <button type="button" onClick={() => clearLog()}>
          Clear
        </button>
        <button type="button" onClick={() => setDebug(false)}>
          Turn off
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Close
        </button>
        {copied && <span>{copied}</span>}
      </div>
      <div className="debug-row">
        <b>Test this passkey</b>
        {service.debugProbe ? (
          test && test.outcomes.length < ROUNDS ? (
            <button type="button" disabled={test.running} onClick={() => sign(test.withPrf, test.outcomes)}>
              {test.running ? `Signing ${done + 1} of ${ROUNDS}…` : `Next (${done + 1} of ${ROUNDS})`}
            </button>
          ) : (
            <>
              <button type="button" onClick={() => sign(true, [])}>
                Sign 3 times with PRF
              </button>
              <button type="button" onClick={() => sign(false, [])}>
                Sign 3 times without PRF
              </button>
            </>
          )
        ) : (
          <span>needs the real wallet</span>
        )}
      </div>
      {test && <p className="debug-summary">{summary(test)}</p>}
      <pre>{text || 'Nothing yet.'}</pre>
    </section>
  );
}
