import { useMemo } from 'react';
import qrcode from 'qrcode-generator';
import { useMessages } from '../../i18n';

/** The modules of a QR code (type by length, level M) as one SVG path in a size × size box. */
export function qrPath(value: string): { size: number; path: string } {
  const qr = qrcode(0, 'M');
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

/** A real, scannable QR code drawn as one SVG path. */
export function QrCode({ value, className = 'qr' }: { value: string; className?: string }) {
  const m = useMessages();
  const { size, path } = useMemo(() => qrPath(value), [value]);
  return (
    <div className={className}>
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={m.common.qrLabel} shapeRendering="crispEdges">
        <path fill="#0f4c5c" d={path} />
      </svg>
    </div>
  );
}
