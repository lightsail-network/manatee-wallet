import { useId } from 'react';
import { MANATEE_BODY } from './Manatee';

// Inline vectors: phones start printing in the button tap, without waiting for images.
function Seagrass({ transform, distant = false }: { transform: string; distant?: boolean }) {
  return (
    <g transform={transform}>
      <path fill={distant ? '#4db6a5' : '#2e9986'} d="M-1 0Q-52-40-42-68C-19-57-26-29 3-7C6-38-22-71-6-93C16-63 7-38 8-15C16-59 51-76 46-59C37-34 24-44 16 0Z" />
      <path fill={distant ? '#48a497' : '#147565'} d="M-12 1C-25-40-57-22-68-47C-24-50-16-30 1-5Q-13-52 9-67C21-49-6-28 9-1C15-27 46-35 58-26Q56-18 40-16T20 2Z" />
      <path fill={distant ? '#7fbf8e' : '#86b55c'} d="M13 1C19-22 33-38 48-39Q45-21 13 1M-19 0Q-39-30-28-48Q-14-36-19 0Z" />
      <path fill={distant ? '#348e7c' : '#0b574f'} d="M-1 1Q-12-14-36-11C-40-6-18-3-16 3M1 3C-11-17-15-22-12-32Q3-34 1 3M6 3Q7-24 26-19Q26-8 6 3" />
    </g>
  );
}

function Fish({ transform }: { transform: string }) {
  return (
    <g transform={transform}>
      <path d="M-16 0C-10-8 3-11 12-2L21-8 20 8 12 2Q0 14-16 0" fill="#f09b46" />
      <path d="M-1-6Q1 0-1 6" fill="none" stroke="#fff5cc" strokeWidth="3" />
      <circle cx="-9" cy="-1" r="1.5" fill="#163f48" />
    </g>
  );
}

/** The wallet's and the site's manatee (Manatee.tsx), swimming across the header. */
function SwimmingManatee() {
  const clip = `card-manatee-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <g transform="translate(373 -6) rotate(-6 164 78) scale(.84)">
      <defs>
        <clipPath id={clip}>
          <path d={MANATEE_BODY} />
        </clipPath>
      </defs>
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
  );
}

export function CardHeaderArt() {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  return (
    <svg viewBox="0 0 680 148" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="#c6f3e7" />
          <stop offset="1" stopColor="#82d6c7" />
        </linearGradient>
      </defs>
      <rect width="680" height="148" fill={`url(#${id})`} />
      <path d="M410 -2h73L338 148h-45ZM494 0h23L364 148h-15ZM554 0h97L483 148h-42Z" fill="#ebfff8" opacity=".34" />
      <path d="M0 12Q87 28 172 13T344 10T516 15T700 12V0H0" fill="#e7f9ed" />
      <path d="M0 125Q57 103 179 122T387 113T589 111T680 87V148H0Z" fill="#6cbbaa" />
      <Seagrass transform="translate(659 143) scale(-1.16 1.16)" distant />
      <Seagrass transform="translate(360 157) scale(.43)" />
      <path d="M0 137C133 106 204 166 366 132S501 154 680 114V152H0Z" fill="#f9eac7" />
      <Seagrass transform="translate(620 156) scale(-.75 .75)" />
      <Seagrass transform="translate(0 154) scale(.58)" />
      <Seagrass transform="translate(45 158) scale(.31)" />
      <Seagrass transform="translate(679 158) scale(.85)" />
      <SwimmingManatee />
      <g fill="none" stroke="#fff" strokeWidth="2">
        <circle cx="390" cy="56" r="5" />
        <circle cx="378" cy="38" r="3" />
        <circle cx="400" cy="28" r="4" />
        <circle cx="580" cy="100" r="3" />
        <circle cx="591" cy="86" r="5" />
      </g>
      <Fish transform="translate(368 83) scale(.63)" />
      <Fish transform="translate(345 102) scale(.45)" />
      <Fish transform="translate(548 117) scale(.6)" />
      <g fill="#e6c490">
        <ellipse cx="133" cy="138" rx="12" ry="3" />
        <ellipse cx="150" cy="141" rx="4" ry="1.4" />
        <ellipse cx="395" cy="137" rx="6" ry="2" />
      </g>
    </svg>
  );
}

export function CardFooterArt() {
  return (
    <svg viewBox="0 0 680 46" preserveAspectRatio="none" aria-hidden="true">
      <path d="M1 42Q69 29 126 40T199 44H1ZM679 42Q611 29 554 40T481 44H679Z" fill="#f7e7c7" />
      <Seagrass transform="translate(33 41) scale(.4)" />
      <Seagrass transform="translate(73 43) scale(-.24 .24)" />
      <Seagrass transform="translate(647 41) scale(-.4 .4)" />
      <Seagrass transform="translate(607 43) scale(.24)" />
      <Fish transform="translate(109 24) scale(.5)" />
      <Fish transform="translate(571 24) scale(.5)" />
    </svg>
  );
}
