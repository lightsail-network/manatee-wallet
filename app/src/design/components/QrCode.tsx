import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { useMessages } from '../../i18n';
import { splitIntoParts } from '../../lib/qrParts';

/** The longest text drawn as one code; a longer one rotates through parts. */
const ONE_CODE_CHARACTERS = 800;
/** Characters of the text in each part: a code at level L of version 15, coarse enough for most cameras to read every part the first time it shows. */
const PIECE_CHARACTERS = 480;
/** At most this many parts: a longer text takes longer pieces instead (spec/formats.md section 15). */
const MAX_PARTS = 100;
const PART_MS = 200;

type Level = 'L' | 'M';

/** The modules of a QR code (type by length unless given, level M unless given) as one SVG path in a size × size box. */
export function qrPath(value: string, level: Level = 'M', type = 0): { size: number; path: string } {
  const qr = qrcode(type as Parameters<typeof qrcode>[0], level);
  qr.addData(value, 'Byte');
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
    }
  }
  return { size, path };
}

/**
 * What each code shows: a short text as it is; a long one in parts of 480
 * characters, or of as many more as keep it within 100 parts (up to 900).
 */
export function qrTexts(value: string): string[] {
  if (value.length <= ONE_CODE_CHARACTERS) return [value];
  return splitIntoParts(value, Math.max(PIECE_CHARACTERS, Math.ceil(value.length / MAX_PARTS)));
}

/** One code for a short text; for a long one, a code per part, all at level L and of the type the longest part needs. */
export function qrCodes(value: string): { size: number; path: string }[] {
  if (value.length <= ONE_CODE_CHARACTERS) return [qrPath(value)];
  const parts = qrTexts(value);
  const longest = parts.reduce((a, b) => (b.length > a.length ? b : a));
  const type = (qrPath(longest, 'L').size - 17) / 4;
  return parts.map((part) => qrPath(part, 'L', type));
}

/** The numbers 0 to n − 1 in a random order. */
function shuffled(n: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

/** A real, scannable QR code drawn as one SVG path; a text too long for one code shows its parts in turn, in a new order each round. */
export function QrCode({ value, className = 'qr' }: { value: string; className?: string }) {
  const m = useMessages();
  const codes = useMemo(() => qrCodes(value), [value]);
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (codes.length < 2) return;
    let order = shuffled(codes.length);
    let at = 0;
    setShown(order[0]!);
    const timer = setInterval(() => {
      at += 1;
      if (at === order.length) {
        order = shuffled(codes.length);
        at = 0;
      }
      setShown(order[at]!);
    }, PART_MS);
    return () => clearInterval(timer);
  }, [codes]);
  const { size, path } = codes[shown] ?? codes[0]!;
  return (
    <div className={className}>
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={m.common.qrLabel} shapeRendering="crispEdges">
        <path fill="#0f4c5c" d={path} />
      </svg>
    </div>
  );
}
