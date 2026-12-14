/** An on/off switch. It reports a press; the owner decides what happens. */
export function Switch({ checked, label, onPress, locked }: { checked: boolean; label: string; onPress: () => void; locked?: boolean }) {
  return (
    <button className="switch" type="button" role="switch" aria-checked={checked} aria-label={label} disabled={locked} onClick={onPress}>
      {locked && (
        <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
          <rect x="3" y="7" width="10" height="7" rx="2" />
          <path d="M5 7V5a3 3 0 0 1 6 0v2" />
        </svg>
      )}
    </button>
  );
}
