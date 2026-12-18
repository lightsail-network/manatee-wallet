// The popup side of the transport: says ready to the window that opened it,
// takes the first request from that window (from an origin that may ask),
// and answers only that origin. One request per window: anything after it is
// ignored, except a cancel of that request until it is answered, and for
// submitOperations the acknowledgement of a hand-over, from the same window
// and origin.

import type { NetworkId } from '../config/networks';
import { type Answer, type HandOver, type Outgoing, type Request, PROTOCOL, originAllowed, protocolError, readIncoming, readyMessage } from './protocol';

/** The window this page runs in, as far as the transport uses it. */
export interface PopupWindow {
  readonly opener: MessageTarget | null;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  addEventListener(type: 'pagehide' | 'beforeunload', listener: () => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'pagehide' | 'beforeunload', listener: () => void): void;
  close(): void;
}

export interface MessageTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface TransportHandlers {
  /** The request, from `origin`: the site shown as asking. */
  request(request: Request, origin: string): void;
  /** The site gave up the request: stop, and close. */
  cancel(): void;
}

export interface Transport {
  /** 'no-opener': opened directly, nothing will come. */
  start(handlers: TransportHandlers): 'waiting' | 'no-opener';
  /** The answer; only the first counts. */
  respond(answer: Answer): void;
  /**
   * submitOperations: where to find the outcome of an envelope about to go
   * out (never the envelope). Settles once the site acknowledged it; rejects
   * without an acknowledgement in ACK_MS, or when the window goes: then it
   * must not go out.
   */
  handOver(data: HandOver): Promise<void>;
  /** Whether the answer went out. */
  readonly answered: boolean;
  close(): void;
}

/** What a refused site is told about the origins this network takes. */
const ORIGIN_RULE = (network: NetworkId): string =>
  network === 'mainnet'
    ? 'On mainnet, Manatee Wallet takes requests from https sites only.'
    : 'Manatee Wallet takes requests from https sites, and from http://localhost, 127.0.0.1 or [::1] on this machine.';

/** How long a window opened without a request waits for one. */
export const REQUEST_WAIT_MS = 60_000;
/** How long the site has to acknowledge a hand-over of a submitOperations request. */
export const ACK_MS = 15_000;

/** The site did not acknowledge an envelope in time. */
export class NotAcknowledged extends Error {
  constructor() {
    super('the site did not acknowledge the transaction');
    this.name = 'NotAcknowledged';
  }
}

export class PopupTransport implements Transport {
  private origin: string | null = null;
  private id: string | null = null;
  private done = false;
  private handlers: TransportHandlers | null = null;
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  /** close() was called: nothing more is handed over. */
  private closed = false;
  /** A submitOperations request: the only one with hand-overs, each waiting for the site's acknowledgement. */
  private acks = false;
  /** The hand-over waiting for the site's acknowledgement. */
  private awaiting: { readonly txHash: string; readonly acknowledged: () => void; readonly unacknowledged: () => void } | null = null;

  constructor(
    private readonly win: PopupWindow,
    private readonly network: NetworkId,
    private readonly waitMs = REQUEST_WAIT_MS,
  ) {}

  get answered(): boolean {
    return this.done;
  }

  start(handlers: TransportHandlers): 'waiting' | 'no-opener' {
    const opener = this.win.opener;
    if (!opener) return 'no-opener';
    // Once per page: a second start (a component mounted again) only takes the new handlers.
    const again = this.handlers !== null;
    this.handlers = handlers;
    if (again) return 'waiting';
    this.win.addEventListener('message', this.onMessage);
    // Chrome delivers what a closing window posts in beforeunload, not later; Safari may skip beforeunload.
    this.win.addEventListener('beforeunload', this.onPageHide);
    this.win.addEventListener('pagehide', this.onPageHide);
    // Who opened the window is not known yet, and the message holds nothing private.
    opener.postMessage(readyMessage(), '*');
    this.waitTimer = setTimeout(() => {
      if (this.id === null) this.close();
    }, this.waitMs);
    return 'waiting';
  }

  respond(answer: Answer): void {
    if (this.done || this.id === null) return;
    this.done = true;
    this.post(
      'result' in answer ? { protocol: PROTOCOL, type: 'response', id: this.id, result: answer.result } : { protocol: PROTOCOL, type: 'response', id: this.id, error: answer.error },
    );
  }

  handOver(data: HandOver): Promise<void> {
    if (!this.acks || this.done || this.id === null || this.closed) return Promise.reject(new NotAcknowledged());
    const id = this.id;
    // One at a time: an earlier one still waiting is not acknowledged now.
    this.awaiting?.unacknowledged();
    return new Promise<void>((resolve, reject) => {
      const settle = (then: () => void) => () => {
        clearTimeout(timer);
        if (this.awaiting === waiting) this.awaiting = null;
        then();
      };
      const timer = setTimeout(() => waiting.unacknowledged(), ACK_MS);
      const waiting = { txHash: data.txHash, acknowledged: settle(resolve), unacknowledged: settle(() => reject(new NotAcknowledged())) };
      this.awaiting = waiting;
      this.post({ protocol: PROTOCOL, type: 'event', id, event: 'signed', data });
    });
  }

  close(): void {
    this.stop();
    this.win.close();
  }

  private stop(): void {
    this.closed = true;
    if (this.waitTimer !== null) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    // A hand-over still waiting will not be acknowledged now: its timer goes, and nothing is sent.
    this.awaiting?.unacknowledged();
    this.win.removeEventListener('message', this.onMessage);
  }

  /** To the site that asked, only: a site that took over the opener in the meantime gets nothing. */
  private post(message: Outgoing): void {
    const opener = this.win.opener;
    if (!opener || this.origin === null) return;
    try {
      opener.postMessage(message, this.origin);
    } catch {
      // The opener is gone: nothing to tell.
    }
  }

  private readonly onMessage = (event: MessageEvent): void => {
    // Only the window that opened this one; never a frame of it, another tab or this page itself.
    if (event.source === null || event.source !== this.win.opener) return;
    const incoming = readIncoming(event.data);
    if (incoming === null) return;
    if (this.id !== null) {
      if (incoming.type === 'request' || incoming.id !== this.id || event.origin !== this.origin) return;
      // Once answered, the request is the site's no more to cancel: the page stays for the person.
      if (incoming.type === 'cancel') {
        if (!this.done) this.handlers?.cancel();
      } else if (this.awaiting !== null && incoming.txHash === this.awaiting.txHash) {
        this.awaiting.acknowledged();
      }
      return;
    }
    if (incoming.type !== 'request') return;
    // An opaque origin cannot be answered, nor shown.
    if (event.origin === 'null') return;
    if (this.waitTimer !== null) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    this.origin = event.origin;
    this.id = incoming.request.id;
    const request: Request = originAllowed(event.origin, this.network)
      ? incoming.request
      : { id: incoming.request.id, method: 'refused', error: protocolError('unsupported-option', undefined, ORIGIN_RULE(this.network)) };
    this.acks = request.method === 'submitOperations';
    this.handlers?.request(request, event.origin);
  };

  private saidClosing = false;
  private readonly onPageHide = (): void => {
    // The window is going: the site hears it at once instead of waiting to notice. Once.
    if (this.id === null || this.saidClosing) return;
    this.saidClosing = true;
    this.post({ protocol: PROTOCOL, type: 'closing' });
  };
}
