import { useId, useRef } from 'react';
import { useMessages } from '../../i18n';

export const MANATEE_BODY = 'M36 82C34 60 52 51 78 38c32-16 98-20 136 6 16 10 26 20 36 24 8-16 46-20 50 8 4 28-32 36-48 16-12 8-26 16-44 20-38 14-96 14-128 2-22-4-42-12-44-32z';

/** The manatee. Tap it and it blows bubbles. One per page at most. */
export function Manatee({ className }: { className?: string }) {
  const m = useMessages();
  // A plain id: React's own ids carry characters that need escaping in url(#…).
  const clip = `manatee-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const ref = useRef<SVGSVGElement>(null);
  const hello = () => {
    const el = ref.current;
    if (!el) return;
    // Restart the animation even when it is still running.
    el.classList.remove('hello');
    void el.getBoundingClientRect();
    el.classList.add('hello');
  };
  return (
    <svg ref={ref} className={className ? `manatee ${className}` : 'manatee'} viewBox="0 0 312 150" role="img" aria-label={m.common.manateeLabel} onClick={hello}>
      <defs>
        <clipPath id={clip}>
          <path d={MANATEE_BODY} />
        </clipPath>
      </defs>
      <g fill="none" stroke="#fff" strokeWidth="2">
        <circle className="pop" cx="26" cy="62" r="4" />
        <circle className="pop" cx="15" cy="70" r="2.6" />
        <circle className="pop" cx="30" cy="76" r="3.2" />
      </g>
      <circle cx="22" cy="52" r="5" fill="none" stroke="#fff" strokeWidth="2" opacity=".85" />
      <circle cx="11" cy="34" r="3" fill="none" stroke="#fff" strokeWidth="2" opacity=".7" />
      <g className="body">
        <path fill="#8b97a1" d={MANATEE_BODY} />
        <g clipPath={`url(#${clip})`}>
          <ellipse cx="56" cy="95" rx="24" ry="18" fill="#a9b3bb" />
          <path fill="#a6b0b9" opacity=".8" d="M84 45c32-18 90-20 124 3-36-10-88-10-124-3z" />
          <ellipse cx="75" cy="81" rx="8" ry="4.5" fill="#f2a3b3" opacity=".65" />
        </g>
        <path fill="#7b8791" d="M104 104c-6 16-12 30-4 38 10 8 28-4 34-32z" />
        <circle cx="78" cy="66" r="3.8" fill="#0f4c5c" />
        <circle cx="79.3" cy="64.6" r="1.3" fill="#fff" />
        <circle cx="41" cy="81" r="1.4" fill="#0f4c5c" opacity=".6" />
        <circle cx="47" cy="78" r="1.4" fill="#0f4c5c" opacity=".6" />
        <path d="M44 99q9 7 20 1" fill="none" stroke="#0f4c5c" strokeWidth="2" strokeLinecap="round" opacity=".55" />
        <circle cx="53" cy="90" r="1.2" fill="#0f4c5c" opacity=".4" />
        <circle cx="60" cy="88" r="1.2" fill="#0f4c5c" opacity=".4" />
        <circle cx="66" cy="93" r="1.2" fill="#0f4c5c" opacity=".4" />
      </g>
    </svg>
  );
}
