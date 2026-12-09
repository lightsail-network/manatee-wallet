// A fake browser window and wallet popup: just enough of window.open,
// postMessage, the message event and localStorage for the SDK.

import { vi } from 'vitest';

export const TESTNET_ORIGIN = 'https://testnet.manateewallet.com';
export const ADDRESS = 'CDFZI6TKYHY5DE3IXLO4XSRWYZZ6PBBWSK3BSARYBGQHCOFGUIRHWMTX';
export const SOURCE = 'GBKB2O2CLAQCTY5LMIOQIPQSUMKBQQJCF3NNFR62V2IOHH6P6LCGUPFB';
export const OTHER = 'GDDJHRNZHK7JI7V6REX7CSULL6JSLKALOGVF4DZPMI7XYHJ3P76HKLWR';
export const XDR = 'AAAAAgAAAABUHTtCWCAp47tiHQQ+EqMUGEEi7aYvdA==';
export const HASH = 'ab'.repeat(32);

export class FakeStorage {
  readonly items = new Map<string, string>();
  readonly touched = new Set<string>();
  throwing = false;
  getItem(key: string): string | null {
    this.touched.add(key);
    if (this.throwing) throw new Error('storage refused');
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.touched.add(key);
    if (this.throwing) throw new Error('storage refused');
    this.items.set(key, String(value));
  }
  removeItem(key: string): void {
    this.touched.add(key);
    if (this.throwing) throw new Error('storage refused');
    this.items.delete(key);
  }
}

export class FakePopup {
  closed = false;
  closedBySdk = false;
  readonly sent: Array<{ message: Record<string, unknown>; targetOrigin: string }> = [];
  readonly page: FakeWindow;
  readonly url: string;
  readonly name: string;
  readonly features: string;
  constructor(page: FakeWindow, url: string, name: string, features: string) {
    this.page = page;
    this.url = url;
    this.name = name;
    this.features = features;
  }

  postMessage(message: unknown, targetOrigin: string): void {
    // Structured clone, as a browser would.
    this.sent.push({ message: structuredClone(message) as Record<string, unknown>, targetOrigin });
  }

  close(): void {
    this.closed = true;
    this.closedBySdk = true;
  }

  /** The requests the SDK sent to this window. */
  get requests(): Array<Record<string, unknown>> {
    return this.sent.filter((s) => s.message.type === 'request').map((s) => s.message);
  }

  /** A message from this window, as the wallet page would send it. */
  say(data: unknown, origin = TESTNET_ORIGIN): void {
    this.page.dispatch(data, origin, this);
  }

  ready(versions: unknown = [1]): void {
    this.say({ protocol: 'stellar-wallet-popup', type: 'ready', versions, wallet: { name: 'Manatee Wallet', rdns: 'com.manateewallet', version: '1.0.0' } });
  }

  respond(body: Record<string, unknown>, id = this.requests[0]?.id): void {
    this.say({ protocol: 'stellar-wallet-popup', type: 'response', id, ...body });
  }

  signed(data: Record<string, unknown>, id = this.requests[0]?.id): void {
    this.say({ protocol: 'stellar-wallet-popup', type: 'event', id, event: 'signed', data });
  }

  closing(): void {
    this.say({ protocol: 'stellar-wallet-popup', type: 'closing' });
  }

  /** The person closes the window. */
  shut(): void {
    this.closed = true;
  }
}

type Listener = (event: { data: unknown; origin: string; source: unknown }) => void;

export class FakeWindow {
  readonly localStorage = new FakeStorage();
  readonly popups: FakePopup[] = [];
  readonly listeners = new Set<Listener>();
  /** What the next window.open does. */
  opening: 'open' | 'blocked' | 'closed' | 'throws' = 'open';
  screenX = 100;
  screenY = 50;
  outerWidth = 1200;
  outerHeight = 900;

  open = vi.fn((url: string, name: string, features: string): FakePopup | null => {
    if (this.opening === 'blocked') return null;
    if (this.opening === 'throws') throw new Error('blocked');
    const popup = new FakePopup(this, url, name, features);
    if (this.opening === 'closed') popup.closed = true;
    this.popups.push(popup);
    return popup;
  });

  addEventListener(type: string, listener: Listener): void {
    if (type === 'message') this.listeners.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    if (type === 'message') this.listeners.delete(listener);
  }

  dispatch(data: unknown, origin: string, source: unknown): void {
    for (const listener of [...this.listeners]) listener({ data: structuredClone(data), origin, source });
  }

  get popup(): FakePopup {
    const popup = this.popups.at(-1);
    if (!popup) throw new Error('no window was opened');
    return popup;
  }
}

/** Lets promise callbacks run. */
export const flush = () => vi.advanceTimersByTimeAsync(0);
