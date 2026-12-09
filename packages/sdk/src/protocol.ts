// The popup protocol: plain JSON messages between the site and the wallet's
// /connect window, all tagged with PROTOCOL. See the README for the sequence.

import type { NetworkName, WalletError } from './types.js';

export const PROTOCOL = 'stellar-wallet-popup';
export const PROTOCOL_VERSION = 1;

export const SDK_NAME = '@lightsail-network/manatee-wallet-sdk';
export const SDK_VERSION = '0.1.0';

/** The wallet sites. Fixed here: a site cannot point the SDK anywhere else. */
export const WALLET_ORIGINS: Readonly<Record<NetworkName, string>> = {
  mainnet: 'https://app.manateewallet.com',
  testnet: 'https://testnet.manateewallet.com',
};

export const NETWORKS: Readonly<Record<NetworkName, { network: string; networkPassphrase: string; label: string }>> = {
  mainnet: { network: 'PUBLIC', networkPassphrase: 'Public Global Stellar Network ; September 2015', label: 'Mainnet' },
  testnet: { network: 'TESTNET', networkPassphrase: 'Test SDF Network ; September 2015', label: 'Testnet' },
};

export const CONNECT_PATH = '/connect';
export const WINDOW_WIDTH = 420;
export const WINDOW_HEIGHT = 720;
/** No `ready` from the window within this long: the wallet is unreachable. */
export const READY_TIMEOUT_MS = 15_000;
/** How often the SDK looks whether the window was closed. */
export const CLOSED_POLL_MS = 400;
/**
 * After the window is seen closed, how long to wait for messages it sent just
 * before closing, which may still be queued behind the check.
 */
export const CLOSED_GRACE_MS = 300;

export type Method = 'getAddress' | 'signTransaction' | 'signAuthEntry';

export interface RequestMessage {
  protocol: typeof PROTOCOL;
  type: 'request';
  v: typeof PROTOCOL_VERSION;
  id: string;
  method: Method;
  params: Record<string, unknown>;
  sdk: { name: string; version: string };
}

export interface CancelMessage {
  protocol: typeof PROTOCOL;
  type: 'cancel';
  id: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A message of this protocol, or null for anything else. Only the tag and the type are checked here. */
export function protocolMessage(data: unknown): (Record<string, unknown> & { type: string }) | null {
  if (!isRecord(data) || data.protocol !== PROTOCOL || typeof data.type !== 'string') return null;
  return data as Record<string, unknown> & { type: string };
}

const STRKEY = /^[GC][A-Z2-7]{55}$/;
const ACCOUNT = /^G[A-Z2-7]{55}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const HASH = /^[0-9a-f]{64}$/;

export const isAddress = (value: unknown): value is string => typeof value === 'string' && STRKEY.test(value);
export const isAccount = (value: unknown): value is string => typeof value === 'string' && ACCOUNT.test(value);
export const isBase64 = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && BASE64.test(value);
export const isHash = (value: unknown): value is string => typeof value === 'string' && HASH.test(value);

/** The wallet's error as sent, keeping only the known fields; null when it is not an error. */
export function walletError(value: unknown): WalletError | null {
  if (!isRecord(value) || !Number.isInteger(value.code) || typeof value.message !== 'string') return null;
  const error: WalletError = { code: value.code as number, message: value.message };
  if (value.ext !== undefined) {
    if (!Array.isArray(value.ext) || !value.ext.every((e) => typeof e === 'string')) return null;
    error.ext = value.ext as string[];
  }
  if (value.reason !== undefined) {
    if (typeof value.reason !== 'string') return null;
    error.reason = value.reason;
  }
  return error;
}

/** A random hex string, for request ids and window names. */
export function randomId(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}
