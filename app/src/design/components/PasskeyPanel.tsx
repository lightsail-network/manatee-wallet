import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useMessages, type Messages } from '../../i18n';
import { useOptionalWalletService } from '../../wallet/context';
import type { PasskeyPromptControl, PromptWhat } from '../../wallet/types';
import { Bubbles } from './Icons';

/** What the panel says: which passkey, and what for, where the wallet tells. */
function textFor({ passkey: m }: Messages, what: PromptWhat | undefined): { title: string; line: string } {
  if (!what) return { title: m.panelTitle, line: m.panelLine };
  if (what.kind === 'create') return { title: what.name === null ? m.createNew : m.createNamed(what.name), line: m.createLine };
  return { title: what.name === null ? m.confirmNew : m.confirmNamed(what.name), line: what.passkey === 'new' ? m.newLine : m.currentLine };
}

/**
 * "Confirm with your passkey": the app's own waiting state while a passkey
 * ceremony runs. Never an imitation of the system dialog. With the mock
 * wallet, tapping it stands in for the passkey. `ahead`: what it says until
 * the first prompt is up.
 */
export function PasskeyPanel({ autoFocus = true, control, ahead }: { autoFocus?: boolean; control?: PasskeyPromptControl; ahead?: PromptWhat }) {
  const m = useMessages();
  const service = useOptionalWalletService();
  // The authorisation page has no wallet service of the app's: it passes its own prompt.
  const passkeyPrompt = control ?? service?.passkeyPrompt;
  if (!passkeyPrompt) throw new Error('PasskeyPanel needs a prompt');
  const prompt = useSyncExternalStore(
    (listener) => passkeyPrompt.subscribe(listener),
    () => passkeyPrompt.state(),
  );
  // Tappable only when this ceremony waits for a tap on the panel.
  const tappable = prompt.waiting && prompt.needsTap;
  // Between two ceremonies, and while the last one is finished off, it goes on saying what it said.
  const [what, setWhat] = useState(ahead);
  if (prompt.waiting && prompt.what !== what) setWhat(prompt.what);
  const text = textFor(m, what);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // No focus ring for focus the person did not move themselves.
    if (autoFocus) ref.current?.focus({ preventScroll: true, focusVisible: false });
  }, [autoFocus]);
  return (
    <button
      ref={ref}
      className="waiting"
      type="button"
      aria-disabled={!tappable}
      aria-live="polite"
      onClick={() => {
        if (tappable) passkeyPrompt.activate();
      }}
    >
      <span className="ring" aria-hidden="true">
        <svg viewBox="0 0 64 64">
          <g fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="20" cy="32" r="11" />
            <path d="M31 32h25M48 32v9M56 32v7" />
          </g>
        </svg>
        <Bubbles />
      </span>
      <b>{text.title}</b>
      <span className="line">{text.line}</span>
      {tappable && <span className="tap">{m.passkey.tapToContinue}</span>}
    </button>
  );
}

/** The same panel for a wait that is not a passkey, such as another device. */
export function WaitingPanel({ title, line }: { title: string; line: string }) {
  return (
    <div className="waiting static" role="status">
      <Bubbles />
      <b>{title}</b>
      <span className="line">{line}</span>
    </div>
  );
}
