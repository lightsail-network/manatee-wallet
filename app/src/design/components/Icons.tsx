// Small inline icons. All decorative: aria-hidden.

export function ChevronLeft() {
  return (
    <svg viewBox="0 0 9 16" aria-hidden="true">
      <path d="M7.500 1.500 1.500 8l6 6.500" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ChevronRight() {
  return (
    <svg viewBox="0 0 9 16" aria-hidden="true">
      <path d="M1.500 1.500 7.500 8l-6 6.500" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function SmallTick() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 8.500 6.500 12 13 4.500" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function PasteIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
        <rect x="4" y="3.5" width="12" height="14" rx="3" />
        <path d="M7.5 3.5V2.6c0-.3.3-.6.6-.6h3.8c.3 0 .6.3.6.6v.9" strokeLinecap="round" />
        <path d="M7.5 9h5M7.5 12.5h3.5" strokeLinecap="round" />
      </g>
    </svg>
  );
}

export function AddressBookIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3.5" y="2.5" width="12" height="15" rx="2.5" />
        <path d="M15.5 6.5h1.5M15.5 10h1.5M15.5 13.5h1.5" />
        <circle cx="9.5" cy="8" r="2.1" />
        <path d="M6.4 14c.5-1.7 1.6-2.6 3.1-2.6s2.6.9 3.1 2.6" />
      </g>
    </svg>
  );
}

/** Two arrows, one up and one down: the two sides change places. */
export function FlipIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M6.500 3v13.500M3 13.200l3.500 3.500L10 13.200M13.500 17V3.500M10 6.800l3.500-3.500L17 6.800" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Two arrows, one to each side: the price, read the other way round. */
export function TurnIcon() {
  return (
    <svg viewBox="0 0 16 14" aria-hidden="true">
      <path d="M4.500 1 1.500 4l3 3M1.500 4h13M11.500 7l3 3-3 3M14.500 10h-13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** From what goes in, above, to what comes out. */
export function ArrowDownIcon() {
  return (
    <svg viewBox="0 0 16 22" aria-hidden="true">
      <path d="M8 2v17M2.500 13.500 8 19l5.500-5.500" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** For a link that opens another site. */
export function OutIcon() {
  return (
    <svg className="out" viewBox="0 0 14 14" aria-hidden="true">
      <path d="M4 2.5h7.5V10M11.5 2.5 2.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ScanIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.5 7V5a2.500 2.500 0 0 1 2.500-2.500h2M13 2.500h2A2.500 2.500 0 0 1 17.500 5v2M17.500 13v2a2.500 2.500 0 0 1-2.500 2.500h-2M7 17.500H5A2.500 2.500 0 0 1 2.500 15v-2M6 10h8" />
      </g>
    </svg>
  );
}

export function PhoneIcon() {
  return (
    <svg viewBox="0 0 26 26" aria-hidden="true">
      <rect x="5" y="3" width="16" height="20" rx="4" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M11 18.5h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function TwoDevicesIcon() {
  return (
    <svg viewBox="0 0 26 26" aria-hidden="true">
      <rect x="2" y="6" width="10" height="15" rx="3" fill="none" stroke="currentColor" strokeWidth="2" />
      <rect x="15" y="3" width="9" height="18" rx="3" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

/** The big bubble on status screens: a tick, a bar, or bubbles while waiting. */
export function ResultMark({ kind }: { kind: 'wait' | 'done' | 'bad' }) {
  if (kind === 'wait') {
    return (
      <div className="mark wait" aria-hidden="true">
        <Bubbles />
      </div>
    );
  }
  if (kind === 'done') {
    return (
      <div className="mark" aria-hidden="true">
        <svg viewBox="0 0 32 32">
          <path d="M7 16.500 13.500 23 25 9.500" fill="none" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    );
  }
  return (
    <div className="mark bad" aria-hidden="true">
      <svg viewBox="0 0 32 32">
        <path d="M16 8v10" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" />
        <circle cx="16" cy="24" r="2.200" fill="currentColor" />
      </svg>
    </div>
  );
}

/** The sun-coloured tick at the top of "done" screens on the bed. */
export function DoneMark() {
  return (
    <div className="done-mark" aria-hidden="true">
      <svg viewBox="0 0 30 30">
        <path d="M6 15.5l6 6 12-13" fill="none" stroke="#0f4c5c" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

export function Bubbles() {
  return (
    <span className="bubbles" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}
