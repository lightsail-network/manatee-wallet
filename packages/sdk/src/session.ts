// One wallet window, for one request. It is opened first (synchronously, in the
// click), then waits for the window's `ready`, sends the request, and settles on
// the window's `response`, on its closing, on a timeout or on an abort.

import { errors } from './errors.js';
import {
  CLOSED_GRACE_MS,
  CLOSED_POLL_MS,
  CONNECT_PATH,
  isBase64,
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

/**
 * What a request comes back with, before the method checks its shape. An
 * error may come with a result: a transaction sent that did not succeed.
 */
export type Outcome = { result: unknown; error?: undefined } | { error: WalletError; result?: unknown };

interface Pending {
  id: string;
  method: Method;
  params: Record<string, unknown>;
  /** The address the request was made for, if known: the signer of a transaction handed over early. */
  address: string | undefined;
  sent: boolean;
  /** The signed transaction the wallet handed over before sending it (`submit: true`): the latest one. */
  signed: { signedTxXdr: string; txHash: string } | null;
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
  ask(method: Method, params: Record<string, unknown>, address: string | undefined, signal: AbortSignal | undefined): Promise<Outcome> {
    this.used = true;
    if (this.done) return Promise.resolve({ error: this.failure ?? errors.popupClosed() });
    return new Promise<Outcome>((resolve) => {
      const pending: Pending = {
        id: randomId(16),
        method,
        params,
        address,
        sent: false,
        signed: null,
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
        if (!p?.sent || message.id !== p.id || message.event !== 'signed' || !isRecord(message.data)) return;
        const { signedTxXdr, txHash } = message.data;
        if (isBase64(signedTxXdr) && isHash(txHash)) p.signed = { signedTxXdr, txHash };
        return;
      }
      case 'response': {
        if (!p?.sent || message.id !== p.id) return;
        if ('error' in message && message.error !== undefined) {
          const error = walletError(message.error);
          if (!error) this.settle({ error: errors.violation('The wallet sent an error the SDK cannot read.') }, false);
          else this.settle('result' in message ? { error, result: message.result } : { error }, false);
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
    } else if (p?.signed) {
      // Handed over, and maybe sent: the outcome is not known.
      this.settle({ error: errors.outcomeUnknown(), result: this.signedEarly(p) }, false);
    } else {
      this.fail(errors.popupClosed(), false);
    }
  }

  private signedEarly(p: Pending): Record<string, unknown> {
    const { signedTxXdr, txHash } = p.signed!;
    return { signedTxXdr, txHash, status: 'unknown', ...(p.address !== undefined ? { signerAddress: p.address } : {}) };
  }

  private abort(): void {
    if (this.done) return;
    const p = this.pending;
    if (p?.signed) {
      // Already handed over, and maybe being sent: it cannot be called back.
      // The window stays open so the wallet can finish sending it.
      this.settle({ error: errors.outcomeUnknown(), result: this.signedEarly(p) }, false);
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
