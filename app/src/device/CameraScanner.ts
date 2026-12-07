// Reads a QR code with the camera. BarcodeDetector where the browser has it;
// elsewhere jsQR (Apache-2.0), bundled with the app and loaded only then, so
// nothing comes from another origin. The camera stops as soon as a code is
// read, the scan is cancelled, or the screen that asked is left.

import type { QrScanner, ScanOptions, ScanPurpose, ScanSession } from './scanner';

/** Finds the text of a QR code in the current video frame, or null. */
type FrameDecoder = (video: HTMLVideoElement) => Promise<string | null>;

export interface CameraScannerOptions {
  /** Defaults to navigator.mediaDevices.getUserMedia. */
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  /** Defaults to BarcodeDetector, else jsQR. */
  decoder?: () => Promise<FrameDecoder>;
  /** How often a frame is looked at, ms. */
  intervalMs?: number;
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}

/** BarcodeDetector when it reads QR codes; otherwise jsQR on a canvas copy of the frame. */
async function defaultDecoder(): Promise<FrameDecoder> {
  const Detector = (globalThis as { BarcodeDetector?: { new (options: { formats: string[] }): BarcodeDetectorLike; getSupportedFormats?: () => Promise<string[]> } }).BarcodeDetector;
  if (Detector) {
    try {
      const formats = (await Detector.getSupportedFormats?.()) ?? ['qr_code'];
      if (formats.includes('qr_code')) {
        const detector = new Detector({ formats: ['qr_code'] });
        return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
      }
    } catch {
      // Fall through to jsQR.
    }
  }
  const { default: jsQR } = await import('jsqr');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  return async (video) => {
    if (!context || video.videoWidth === 0) return null;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    context.drawImage(video, 0, 0);
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
  };
}

export class CameraScanner implements QrScanner {
  private current: ScanSession | null = null;
  private scans = 0;
  private readonly listeners = new Set<() => void>();
  private readonly getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  private readonly decoder: () => Promise<FrameDecoder>;
  private readonly intervalMs: number;

  constructor(options: CameraScannerOptions = {}) {
    this.getUserMedia = options.getUserMedia ?? ((c) => navigator.mediaDevices.getUserMedia(c));
    this.decoder = options.decoder ?? defaultDecoder;
    this.intervalMs = options.intervalMs ?? 150;
  }

  session(): ScanSession | null {
    return this.current;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  scan(purpose: ScanPurpose, options: ScanOptions = {}): Promise<string | null> {
    this.current?.cancel();
    const id = ++this.scans;
    return new Promise<string | null>((resolve) => {
      let stream: MediaStream | null = null;
      let video: HTMLVideoElement | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let done = false;
      const finish = (text: string | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        for (const track of stream?.getTracks() ?? []) track.stop();
        if (video) video.srcObject = null;
        if (this.current?.id === id) this.set(null);
        resolve(text);
      };
      const session: ScanSession = {
        id,
        purpose,
        problem: null,
        inline: options.inline === true,
        attach: (element) => {
          video = element;
          if (element && stream) void start();
        },
        cancel: () => finish(null),
      };
      const start = async () => {
        const v = video;
        if (!v || !stream || done) return;
        v.srcObject = stream;
        v.muted = true;
        v.setAttribute('playsinline', '');
        try {
          await v.play();
        } catch {
          // Autoplay of a muted inline stream is allowed; a failure leaves the frame black, the decoder simply finds nothing.
        }
        let decode: FrameDecoder;
        try {
          decode = await this.decoder();
        } catch {
          return this.fail(session);
        }
        const look = async () => {
          if (done) return;
          let text: string | null = null;
          try {
            text = await decode(v);
          } catch {
            text = null;
          }
          if (text) return finish(text.trim());
          timer = setTimeout(() => void look(), this.intervalMs);
        };
        void look();
      };
      this.set(session);
      // Asked for here, before any await: the tap that led here counts for the permission prompt.
      this.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }).then(
        (s) => {
          if (done) {
            for (const track of s.getTracks()) track.stop();
            return;
          }
          stream = s;
          if (video) void start();
        },
        () => this.fail(session),
      );
    });
  }

  /** No camera, or no permission: the overlay says so and waits to be closed. */
  private fail(session: ScanSession): void {
    if (this.current?.id !== session.id) return;
    this.set({ ...session, problem: 'camera' });
  }

  private set(session: ScanSession | null): void {
    this.current = session;
    for (const listener of this.listeners) listener();
  }
}
