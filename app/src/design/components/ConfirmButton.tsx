import type { ReactNode } from 'react';

/**
 * The button before the passkey: `busy` while what it confirms is prepared,
 * when it keeps its place and its focus but looks disabled. The tap goes
 * straight to `onTap`, where the prompt must start; without one it submits its
 * form.
 */
export function ConfirmButton({ busy, ghost = false, onTap, children }: { busy: boolean; ghost?: boolean; onTap?: () => void; children: ReactNode }) {
  return (
    <button className={ghost ? 'btn ghost' : 'btn'} type={onTap ? 'button' : 'submit'} aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={onTap}>
      {children}
    </button>
  );
}
