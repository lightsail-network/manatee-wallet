import { useMemo } from 'react';
import qrcode from 'qrcode-generator';
import { useMessages } from '../../i18n';

/** A real, scannable QR code drawn as one SVG path. */
export function QrCode({ value, className = 'qr' }: { value: string; className?: string }) {
  const m = useMessages();
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(value, 'Byte');
    qr.make();
    const count = qr.getModuleCount();
    let d = '';
    for (let y = 0; y < count; y += 1) {
      for (let x = 0; x < count; x += 1) {
        if (qr.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
      }
    }
    return { size: count, path: d };
  }, [value]);
  return (
    <div className={className}>
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={m.common.qrLabel} shapeRendering="crispEdges">
        <path fill="#0f4c5c" d={path} />
      </svg>
    </div>
  );
}
