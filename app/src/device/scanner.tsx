import { createContext, useCallback, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { useMessages } from '../i18n';

/** What a scan is for, so a scanner can tell the person what to point at. */
export type ScanPurpose = 'address' | 'pairing-code' | 'add-request';

export interface ScanOptions {
  auto?: boolean;
}

/** A scan under way, for the page's ScanBox that shows the camera. */
export interface ScanSession {
  id: number;
  purpose: ScanPurpose;
  /** 'camera': no camera, or no permission to use it. */
  problem: 'camera' | null;
  /** The box's video element, once it is there (null when it goes). */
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
   * The camera shows in the page's ScanBox for the same purpose.
   */
  scan(purpose: ScanPurpose, options?: ScanOptions): Promise<string | null>;
  /** A scanner that shows the camera: its session, for the ScanBox. */
  session?(): ScanSession | null;
  subscribe?(listener: () => void): () => void;
}

const ScannerContext = createContext<QrScanner | null>(null);

export function ScannerProvider({ scanner, children }: { scanner: QrScanner; children: ReactNode }) {
  return (
    <ScannerContext.Provider value={scanner}>{children}</ScannerContext.Provider>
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

function useScanSession(scanner: QrScanner): ScanSession | null {
  return useSyncExternalStore(
    scanner.subscribe ? (listener) => scanner.subscribe?.(listener) ?? (() => undefined) : NO_SESSION,
    () => scanner.session?.() ?? null,
  );
}

/**
 * The scanner box: the camera runs inside it, under the corner marks, in the
 * page. A tap starts it (`onStart` scans); "Stop camera" stops it; without a
 * camera the box says so. Leaving the page stops it. `whileScanning`: the box
 * is there only while a scan runs (a form with a scan button), with a way to
 * close it when there is no camera; otherwise it stays, the step's main action.
 */
export function ScanBox({ purpose, hint, onStart, whileScanning = false }: { purpose: ScanPurpose; hint: string; onStart: () => void; whileScanning?: boolean }) {
  const m = useMessages();
  const scanner = useScanner();
  const session = useScanSession(scanner);
  const mine = session?.purpose === purpose ? session : null;
  const live = mine !== null && !mine.problem;
  const attach = useCallback((video: HTMLVideoElement | null) => scanner.session?.()?.attach(video), [scanner, mine?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(
    () => () => {
      const current = scanner.session?.();
      if (current?.purpose === purpose) current.cancel();
    },
    [scanner, purpose],
  );
  if (whileScanning && !mine) return null;
  return (
    <>
      <button className={live ? 'scanner live' : 'scanner'} type="button" aria-label={hint} onClick={live ? undefined : onStart}>
        {live && <video ref={attach} aria-hidden="true" muted playsInline />}
        {!live && <p>{mine?.problem ? m.scan.noCamera : hint}</p>}
      </button>
      {live && (
        <div className="scan-live">
          <p>{hint}</p>
          <button className="link" type="button" onClick={() => mine.cancel()}>
            {m.scan.stop}
          </button>
        </div>
      )}
      {whileScanning && mine?.problem && (
        <div className="scan-live">
          <button className="link" type="button" onClick={() => mine.cancel()}>
            {m.common.close}
          </button>
        </div>
      )}
    </>
  );
}
