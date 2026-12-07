/** A small "i" that shows or hides one short explanation, given by id. */
export function InfoButton({ label, controls, open, onToggle }: { label: string; controls: string; open: boolean; onToggle: () => void }) {
  return (
    <button className="info" type="button" aria-label={label} aria-expanded={open} aria-controls={controls} onClick={onToggle}>
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M10 9v5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="10" cy="6.2" r="1.1" fill="currentColor" />
      </svg>
    </button>
  );
}
