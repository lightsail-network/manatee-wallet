import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useMessages } from '../../i18n';
import { useOptionalWalletService } from '../../wallet/context';
import type { PasskeyPromptControl } from '../../wallet/types';
import { Bubbles } from './Icons';

/**
 * "Confirm with your passkey": the app's own waiting state while a passkey
 * ceremony runs. Never an imitation of the system dialog. With the mock
 * wallet, tapping it stands in for the passkey.
 */
export function PasskeyPanel({ autoFocus = true, control }: { autoFocus?: boolean; control?: PasskeyPromptControl }) {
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
      <b>{m.passkey.panelTitle}</b>
      <span className="line">{m.passkey.panelLine}</span>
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
