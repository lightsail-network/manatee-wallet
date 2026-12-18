// One wallet window, for one request. It is opened first (synchronously, in the
// click), then waits for the window's `ready`, sends the request, and settles on
// the window's `response`, on its closing, on a timeout or on an abort.
//
// For submitOperations the wallet hands over what identifies each envelope
// (`signed`: its hashes, its ledgers and the account's authorization, never
// the envelope itself) and sends it only once the site has kept that (`ack`).
// From the first `ack` on, the request may have been sent: a window that goes
// away, or an abort, then settles with HANDED_OVER instead of an error, since
// the status tells.

import { errors } from './errors.js';
import {
  type AckMessage,
  CLOSED_GRACE_MS,
  CLOSED_POLL_MS,
  CONNECT_PATH,
  isHash,
  isRecord,
  type Method,
  PROTOCOL,
  PROTOCOL_VERSION,
  protocolMessage,
  randomId,
  READY_TIMEOUT_MS,
  type RequestMessage,
  SDK_NAME,
  SDK_VERSION,
  walletError,
  WINDOW_HEIGHT,
  WINDOW_WIDTH,
} from './protocol.js';
import type { WalletError } from './types.js';

/** What a request comes back with, before the method checks its shape. */
export type Outcome = { result: unknown; error?: undefined } | { error: WalletError; result?: undefined };

/** The result of a submitOperations request that was acknowledged and then left without an answer. */
export const HANDED_OVER: unique symbol = Symbol('handed over');

/** For a submitOperations request: keeps what the wallet hands over before sending each envelope. */
export interface Handover {
  /** True once what the wallet handed over is kept; false when it cannot be read or kept, and then no `ack` is sent. */
  keep(data: Record<string, unknown>): boolean;
}

interface Pending {
  id: string;
  method: Method;
  params: Record<string, unknown>;
  sent: boolean;
  /** Only for submitOperations. */
  handover: Handover | undefined;
  /** An `ack` was sent: the wallet may have sent the transaction. */
  acked: boolean;
  resolve: (outcome: Outcome) => void;
  signal: AbortSignal | undefined;
  onAbort: (() => void) | undefined;
}

type Timer = ReturnType<typeof setTimeout>;

function windowFeatures(win: Window): string {
  let features = `popup,width=${WINDOW_WIDTH},height=${WINDOW_HEIGHT}`;
  // Centred on the site's window, where the browser reports where that is.
  const { screenX, screenY, outerWidth, outerHeight } = win;
  if ([screenX, screenY, outerWidth, outerHeight].every((n) => Number.isFinite(n) && n >= 0) && outerWidth > 0) {
    const left = Math.max(0, Math.round(screenX + (outerWidth - WINDOW_WIDTH) / 2));
    const top = Math.max(0, Math.round(screenY + (outerHeight - WINDOW_HEIGHT) / 2));
    features += `,left=${left},top=${top}`;
  }
  return features;
}

export class Session {
  private readonly walletOrigin: string;
  private readonly onDone: () => void;
  private win: Window | null = null;
  private popup: Window | null = null;
  private ready = false;
  private done = false;
  /** Why the window failed before any request was made; given to the first request. */
  private failure: WalletError | null = null;
  private pending: Pending | null = null;
  private used = false;
  private readyTimer: Timer | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private graceTimer: Timer | undefined;
  private readonly onMessage = (event: MessageEvent) => this.receive(event);

  constructor(walletOrigin: string, onDone: () => void) {
    this.walletOrigin = walletOrigin;
    this.onDone = onDone;
  }

  /** Whether a request was already made in this window. */
  get isUsed(): boolean {
    return this.used;
  }

  /**
   * Opens the wallet window. Must run synchronously inside the click that
   * started it, or the browser blocks the window.
   */
  open(): void {
    const win = globalThis.window;
    if (!win || typeof win.open !== 'function') {
      this.fail(errors.noWindow(), false);
      return;
    }
    this.win = win;
    // Listen before opening, so no message can come before the listener.
    win.addEventListener('message', this.onMessage);
    let popup: Window | null = null;
    try {
      // A random name, so no other frame on the page can reach this window by
      // name; no noopener, so the window can answer through window.opener.
      popup = win.open(this.walletOrigin + CONNECT_PATH, `manatee-${randomId(12)}`, windowFeatures(win));
    } catch {
      popup = null;
    }
    if (!popup || popup.closed) {
      this.fail(errors.popupBlocked(), false);
      return;
    }
    this.popup = popup;
    this.readyTimer = setTimeout(() => this.fail(errors.noAnswer(), true), READY_TIMEOUT_MS);
    this.pollTimer = setInterval(() => this.checkClosed(), CLOSED_POLL_MS);
  }

  /** Sends one request through this window and waits for its outcome. */
  ask(method: Method, params: Record<string, unknown>, signal: AbortSignal | undefined, handover?: Handover): Promise<Outcome> {
    this.used = true;
    if (this.done) return Promise.resolve({ error: this.failure ?? errors.popupClosed() });
    return new Promise<Outcome>((resolve) => {
      const pending: Pending = {
        id: randomId(16),
        method,
        params,
        sent: false,
        handover,
        acked: false,
        resolve,
        signal,
        onAbort: undefined,
      };
      this.pending = pending;
      if (signal) {
        if (signal.aborted) {
          this.abort();
          return;
        }
        pending.onAbort = () => this.abort();
        signal.addEventListener('abort', pending.onAbort, { once: true });
      }
      if (this.ready) this.send();
    });
  }

  /**
   * Ends a prepared window whose request the SDK turned down before sending
   * anything: the request counts as made, and the window is closed.
   */
  refuse(): void {
    this.used = true;
    this.close();
  }

  /** Closes the window, for a prepared window that is not needed. */
  close(): void {
    if (this.done) return;
    if (this.pending) {
      this.abort();
      return;
    }
    this.fail(errors.popupClosed(), true);
  }

  private post(message: object): void {
    try {
      this.popup?.postMessage(message, this.walletOrigin);
    } catch {
      // The window is going away; the closed check settles the request.
    }
  }

  private send(): void {
    const p = this.pending;
    if (!p || p.sent) return;
    p.sent = true;
    const message: RequestMessage = {
      protocol: PROTOCOL,
      type: 'request',
      v: PROTOCOL_VERSION,
      id: p.id,
      method: p.method,
      params: p.params,
      sdk: { name: SDK_NAME, version: SDK_VERSION },
    };
    this.post(message);
  }

  private receive(event: MessageEvent): void {
    if (this.done) return;
    // Only the window this session opened, and only from the wallet's site.
    if (event.origin !== this.walletOrigin || !this.popup || event.source !== this.popup) return;
    const message = protocolMessage(event.data);
    if (!message) return;
    const p = this.pending;
    switch (message.type) {
      case 'ready': {
        if (this.ready) {
          // The window loaded again (the person reloaded it): a request already
          // sent is lost with the old page. It is not sent again.
          if (p?.sent) this.windowGone();
          return;
        }
        const versions = message.versions;
        if (!Array.isArray(versions)) return;
        if (!versions.includes(PROTOCOL_VERSION)) {
          this.fail(errors.unreachable('The wallet does not speak this version of the protocol.'), true);
          return;
        }
        this.ready = true;
        clearTimeout(this.readyTimer);
        this.send();
        return;
      }
      case 'event': {
        // Only a submitOperations request has a hand-over: no envelope, what
        // identifies it. Kept first, then acknowledged: the wallet sends only
        // what the site can look up.
        if (!p?.sent || !p.handover || message.id !== p.id || message.event !== 'signed' || !isRecord(message.data)) return;
        const { txHash } = message.data;
        if (!isHash(txHash) || !p.handover.keep(message.data)) return;
        p.acked = true;
        const ack: AckMessage = { protocol: PROTOCOL, type: 'ack', id: p.id, txHash };
        this.post(ack);
        return;
      }
      case 'response': {
        if (!p?.sent || message.id !== p.id) return;
        if (p.acked && !this.readable(message)) {
          // Maybe sent: an answer that cannot be read does not undo that.
          this.settle({ result: HANDED_OVER }, false);
          return;
        }
        if ('error' in message && message.error !== undefined) {
          const error = walletError(message.error);
          if (!error) this.settle({ error: errors.violation('The wallet sent an error the SDK cannot read.') }, false);
          else this.settle({ error }, false);
        } else if ('result' in message) {
          this.settle({ result: message.result }, false);
        } else {
          this.settle({ error: errors.violation('The wallet sent an answer the SDK cannot read.') }, false);
        }
        return;
      }
      case 'closing': {
        // The page is unloading: closed, or reloaded. Before any request a
        // reload is harmless (a new `ready` follows) and a close is caught by
        // the closed check.
        if (p?.sent) this.windowGone();
        return;
      }
      default:
        return;
    }
  }

  /** Whether a response carries an error or a result the protocol allows. */
  private readable(message: Record<string, unknown>): boolean {
    if ('error' in message && message.error !== undefined) return walletError(message.error) !== null;
    return 'result' in message;
  }

  private checkClosed(): void {
    if (this.done || !this.popup || !this.popup.closed || this.graceTimer !== undefined) return;
    clearInterval(this.pollTimer);
    // Let messages the window sent just before it closed arrive first.
    this.graceTimer = setTimeout(() => this.windowGone(), CLOSED_GRACE_MS);
  }

  /** The window closed or reloaded. */
  private windowGone(): void {
    if (this.done) return;
    const p = this.pending;
    if (!this.ready) {
      // Closed before the wallet page ever answered: most often this page's
      // Cross-Origin-Opener-Policy cut the window off.
      this.fail(errors.noAnswer(), false);
    } else if (p?.acked) {
      // Acknowledged, and maybe sent: the status tells.
      this.settle({ result: HANDED_OVER }, false);
    } else {
      this.fail(errors.popupClosed(), false);
    }
  }

  private abort(): void {
    if (this.done) return;
    const p = this.pending;
    if (p?.acked) {
      // Acknowledged, and maybe being sent: it cannot be called back. The
      // window stays open so the wallet can finish sending it.
      this.settle({ result: HANDED_OVER }, false);
      return;
    }
    if (p?.sent) this.post({ protocol: PROTOCOL, type: 'cancel', id: p.id });
    this.settle({ error: errors.aborted() }, true);
  }

  private fail(error: WalletError, closeWindow: boolean): void {
    if (this.done) return;
    if (this.pending) this.settle({ error }, closeWindow);
    else {
      this.failure = error;
      this.finish(closeWindow);
    }
  }

  private settle(outcome: Outcome, closeWindow: boolean): void {
    if (this.done) return;
    const p = this.pending;
    this.finish(closeWindow);
    p?.resolve(outcome);
  }

  private finish(closeWindow: boolean): void {
    this.done = true;
    clearTimeout(this.readyTimer);
    clearInterval(this.pollTimer);
    clearTimeout(this.graceTimer);
    this.win?.removeEventListener('message', this.onMessage);
    const p = this.pending;
    if (p?.signal && p.onAbort) p.signal.removeEventListener('abort', p.onAbort);
    if (closeWindow) {
      try {
        this.popup?.close();
      } catch {
        // Already gone.
      }
    }
    this.onDone();
  }
}
