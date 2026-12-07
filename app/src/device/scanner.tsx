import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import { useMessages } from '../i18n';

/** What a scan is for, so a scanner can tell the person what to point at. */
export type ScanPurpose = 'address' | 'pairing-code' | 'add-request';

/** A scan under way, for the overlay that shows the camera. */
export interface ScanSession {
  id: number;
  purpose: ScanPurpose;
  /** 'camera': no camera, or no permission to use it. */
  problem: 'camera' | null;
  /** The overlay's video element, once it is there (null when it goes). */
  attach(video: HTMLVideoElement | null): void;
  cancel(): void;
}

/**
 * Reads a QR code with the camera. A device capability, not part of the
 * wallet: CameraScanner in the browser, MockScanner in development.
 */
export interface QrScanner {
  /** The text in the code, or null when nothing was read (cancelled, no camera). */
  scan(purpose: ScanPurpose): Promise<string | null>;
  /** A scanner that shows the camera: its session, for the overlay. */
  session?(): ScanSession | null;
  subscribe?(listener: () => void): () => void;
}

const ScannerContext = createContext<QrScanner | null>(null);

export function ScannerProvider({ scanner, children }: { scanner: QrScanner; children: ReactNode }) {
  return (
    <ScannerContext.Provider value={scanner}>
      {children}
      <ScanOverlay scanner={scanner} />
    </ScannerContext.Provider>
  );
}

export function useScanner(): QrScanner {
  const scanner = useContext(ScannerContext);
  if (!scanner) throw new Error('useScanner outside ScannerProvider');
  return scanner;
}

const NO_SESSION = () => () => undefined;

/** The camera, over the page, while a scan runs. */
function ScanOverlay({ scanner }: { scanner: QrScanner }) {
  const m = useMessages();
  const session = useSyncExternalStore(
    scanner.subscribe ? (listener) => scanner.subscribe?.(listener) ?? (() => undefined) : NO_SESSION,
    () => scanner.session?.() ?? null,
  );
  if (!session) return null;
  return (
    <div className="scan-overlay" role="dialog" aria-modal="true" aria-labelledby="scan-title">
      <h2 id="scan-title">{session.problem ? m.scan.noCamera : m.scan.title}</h2>
      {!session.problem && <video ref={(el) => session.attach(el)} aria-hidden="true" muted playsInline />}
      <div className="stack">
        <button className="btn ghost" type="button" autoFocus onClick={() => session.cancel()}>
          {session.problem ? m.common.close : m.common.cancel}
        </button>
      </div>
    </div>
  );
}
