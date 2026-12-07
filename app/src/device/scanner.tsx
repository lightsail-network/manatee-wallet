import { createContext, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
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
  /**
   * The text in the code, or null when nothing was read (cancelled, no
   * camera). `auto`: started by the page, not by a tap (see useAutoScan).
   */
  scan(purpose: ScanPurpose, options?: { auto?: boolean }): Promise<string | null>;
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

/**
 * Starts a scan by itself on each entry into a step whose main action is
 * scanning (`active` turning on), and stops the camera when the step or the
 * screen is left. Once per entry: a cancelled scan does not start again.
 * Started a moment later, so React's development double run starts one.
 */
export function useAutoScan(active: boolean, start: () => void): void {
  const scanner = useScanner();
  const startRef = useRef(start);
  useEffect(() => {
    startRef.current = start;
  });
  useEffect(() => {
    if (!active) return;
    let started = false;
    const timer = setTimeout(() => {
      started = true;
      startRef.current();
    }, 0);
    return () => {
      clearTimeout(timer);
      if (started) scanner.session?.()?.cancel();
    };
  }, [active, scanner]);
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
