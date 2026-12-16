import { createContext, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { useMessages } from '../i18n';

/** What a scan is for, so a scanner can tell the person what to point at. */
export type ScanPurpose = 'address' | 'pairing-code' | 'add-request' | 'contacts';

export interface ScanOptions {
  auto?: boolean;
}

/** A scan under way, for the page's ScanBox that shows the camera. */
export interface ScanSession {
  id: number;
  purpose: ScanPurpose;
  /** 'camera': no camera, or no permission to use it. */
  problem: 'camera' | null;
  /** Parts read of a text shown as a series of codes, once the first is read. */
  progress: { read: number; total: number } | null;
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

/** iOS can briefly letterbox the native video as the camera opens. Draw the
 * centre square ourselves from the first frame. The decoder still sees the
 * entire video, which also serves as a fallback if canvas is unavailable. */
function CameraPreview({ session }: { session: ScanSession }) {
  // The session object changes with its progress; the video stays attached.
  const { attach } = session;
  const source = useRef<HTMLVideoElement>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const video = source.current!;
    const canvas = preview.current!;
    const pixels = Math.round(canvas.clientWidth * window.devicePixelRatio);
    const byFrame = typeof video.requestVideoFrameCallback === 'function';
    let frame: number | undefined;
    const start = () => {
      const context = canvas.getContext('2d');
      if (!context) {
        canvas.hidden = true;
        return;
      }
      const paint = () => {
        const { videoWidth: width, videoHeight: height } = video;
        const side = Math.min(width, height);
        if (side > 0 && video.readyState >= video.HAVE_CURRENT_DATA) {
          const size = Math.min(side, pixels || side);
          if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;
          context.drawImage(video, (width - side) / 2, (height - side) / 2, side, side, 0, 0, size, size);
        }
        frame = byFrame ? video.requestVideoFrameCallback(paint) : requestAnimationFrame(paint);
      };
      paint();
    };
    video.addEventListener('playing', start, { once: true });
    attach(video);
    return () => {
      video.removeEventListener('playing', start);
      if (frame !== undefined) {
        if (byFrame) video.cancelVideoFrameCallback(frame);
        else cancelAnimationFrame(frame);
      }
      attach(null);
    };
  }, [attach]);
  return (
    <>
      <video ref={source} aria-hidden="true" muted playsInline />
      <canvas ref={preview} aria-hidden="true" />
    </>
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
        {live && <CameraPreview key={mine.id} session={mine} />}
        {!live && <p>{mine?.problem ? m.scan.noCamera : hint}</p>}
      </button>
      {live && (
        <div className="scan-live">
          <p>{mine.progress ? m.scan.progress(mine.progress.read, mine.progress.total) : hint}</p>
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
