// The popup protocol between a site and the wallet's authorisation page
// (/connect): plain JSON messages with protocol "stellar-wallet-popup".
//
//   popup → site   ready     { versions, wallet }                     to "*"
//   site → popup   request   { v, id, method, params, sdk }
//   popup → site   event     { id, event: "signed", data }            to the site's origin
//   popup → site   response  { id, result } or { id, error }, or both  to the site's origin
//   site → popup   cancel    { id }
//   popup → site   closing   {}                                       to the site's origin
//
// This module only reads and writes messages; it holds no state. Errors use
// SEP-43's codes (-1 to -4) plus -5 (not supported), and a stable `reason`.
// A transaction the wallet sent that did not succeed answers with both: the
// error, and what is known of the transaction (its hash, its status).

import type { NetworkId } from '../config/networks';

export const PROTOCOL = 'stellar-wallet-popup';
/** Protocol versions this page speaks. */
export const VERSIONS: readonly number[] = [1];
export const WALLET = { name: 'Manatee Wallet', rdns: 'com.manateewallet', version: '1' } as const;

/** The longest request id taken. */
const MAX_ID = 128;

export type ErrorCode = -1 | -2 | -3 | -4 | -5;

/** Stable tokens for programs; never translated. */
export type Reason =
  | 'user-rejected'
  | 'unsupported-method'
  | 'unsupported-option'
  | 'unsupported-source'
  | 'network-mismatch'
  | 'address-mismatch'
  | 'invalid-xdr'
  | 'invalid-transaction'
  | 'foreign-authorization'
  | 'forbidden-invocation'
  | 'expiry-too-long'
  | 'expired'
  | 'fee-limit'
  | 'simulation-failed'
  | 'rpc-unavailable'
  | 'submission-failed'
  | 'transaction-failed'
  | 'transaction-expired'
  | 'outcome-unknown'
  | 'account-not-ready'
  | 'insufficient-fee-balance'
  | 'timeout'
  | 'internal-error';

export interface ProtocolError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly ext?: readonly string[];
  readonly reason: Reason;
}

/** The code each reason goes with. */
const CODES: Record<Reason, ErrorCode> = {
  'user-rejected': -4,
  'unsupported-method': -5,
  'unsupported-option': -5,
  'unsupported-source': -5,
  'network-mismatch': -3,
  'address-mismatch': -3,
  'invalid-xdr': -3,
  'invalid-transaction': -3,
  'foreign-authorization': -3,
  'forbidden-invocation': -3,
  'expiry-too-long': -3,
  expired: -3,
  'fee-limit': -3,
  'simulation-failed': -3,
  'rpc-unavailable': -2,
  'submission-failed': -2,
  'transaction-failed': -2,
  'transaction-expired': -2,
  'outcome-unknown': -2,
  'account-not-ready': -1,
  'insufficient-fee-balance': -1,
  timeout: -1,
  'internal-error': -1,
};

const MESSAGES: Record<Reason, string> = {
  'user-rejected': 'The request was rejected.',
  'unsupported-method': 'Manatee Wallet does not support this method.',
  'unsupported-option': 'Manatee Wallet does not support this option.',
  'unsupported-source': 'Manatee Wallet signs transactions whose source is its Relay account (sourceAccount from getAddress). Use signAuthEntry to pay yourself.',
  'network-mismatch': 'The request is for another network.',
  'address-mismatch': 'The request is for another wallet than the one on this device.',
  'invalid-xdr': 'The XDR could not be read.',
  'invalid-transaction': 'The transaction is not one Manatee Wallet takes.',
  'foreign-authorization': 'The call needs an authorisation other than the wallet’s.',
  'forbidden-invocation': 'The call touches the wallet itself or a contract it relies on.',
  'expiry-too-long': 'The authorisation would stay valid longer than the wallet allows.',
  expired: 'The request has expired.',
  'fee-limit': 'The fee would be over the wallet’s limit.',
  'simulation-failed': 'The call would fail.',
  'rpc-unavailable': 'The network could not be reached.',
  'submission-failed': 'The network refused the transaction. Nothing happened.',
  'transaction-failed': 'The transaction failed on the ledger. Its fee was spent; nothing else took effect.',
  'transaction-expired': 'The transaction expired before it reached the ledger. Nothing happened.',
  'outcome-unknown': 'The outcome of the transaction is not known yet. Look it up by its hash before doing it again.',
  'account-not-ready': 'The wallet is not set up yet.',
  'insufficient-fee-balance': 'The wallet’s fee balance is too low.',
  timeout: 'The request was not confirmed in time.',
  'internal-error': 'Something went wrong in the wallet.',
};

export function protocolError(reason: Reason, ext?: readonly string[], message?: string): ProtocolError {
  return { code: CODES[reason], message: message ?? MESSAGES[reason], reason, ...(ext && ext.length > 0 ? { ext: [...ext] } : {}) };
}

// ---------- Requests ----------

export interface SigningOptions {
  readonly networkPassphrase: string | null;
  readonly address: string | null;
}

export type Request =
  | { readonly id: string; readonly method: 'getAddress' }
  | { readonly id: string; readonly method: 'signTransaction'; readonly xdr: unknown; readonly opts: SigningOptions & { readonly submit: boolean } }
  | { readonly id: string; readonly method: 'signAuthEntry'; readonly authEntry: unknown; readonly opts: SigningOptions }
  /** A request answered at once, before anything is shown. */
  | { readonly id: string; readonly method: 'refused'; readonly error: ProtocolError };

export type Incoming = { readonly type: 'request'; readonly request: Request } | { readonly type: 'cancel'; readonly id: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID;

/**
 * A message from the site, or null for anything that is not one of ours
 * (ignored). A request with an id is always answerable: what this page does
 * not take comes back as `refused`, with its error.
 */
export function readIncoming(data: unknown): Incoming | null {
  if (!isObject(data) || data['protocol'] !== PROTOCOL) return null;
  if (data['type'] === 'cancel') return isId(data['id']) ? { type: 'cancel', id: data['id'] } : null;
  if (data['type'] !== 'request' || !isId(data['id'])) return null;
  const id = data['id'];
  const refused = (error: ProtocolError): Incoming => ({ type: 'request', request: { id, method: 'refused', error } });
  if (typeof data['v'] !== 'number' || !VERSIONS.includes(data['v'])) return refused(protocolError('unsupported-option', undefined, `Protocol version ${String(data['v'])} is not supported; use one of ${VERSIONS.join(', ')}.`));
  const method = data['method'];
  const params = data['params'] === undefined ? {} : data['params'];
  if (!isObject(params)) return refused(protocolError('invalid-xdr', undefined, 'params must be an object.'));
  switch (method) {
    case 'getAddress':
      return { type: 'request', request: { id, method } };
    case 'signTransaction': {
      const opts = readOptions(params['opts']);
      if ('error' in opts) return refused(opts.error);
      const o = isObject(params['opts']) ? params['opts'] : {};
      if (o['submitUrl'] !== undefined) return refused(protocolError('unsupported-option', undefined, 'submitUrl is not supported: Manatee Wallet submits through its own RPC.'));
      if (o['submit'] !== undefined && typeof o['submit'] !== 'boolean') return refused(protocolError('invalid-transaction', undefined, 'opts.submit must be a boolean.'));
      return { type: 'request', request: { id, method, xdr: params['xdr'], opts: { ...opts, submit: o['submit'] === true } } };
    }
    case 'signAuthEntry': {
      const opts = readOptions(params['opts']);
      if ('error' in opts) return refused(opts.error);
      return { type: 'request', request: { id, method, authEntry: params['authEntry'], opts } };
    }
    default:
      return refused(protocolError('unsupported-method', undefined, typeof method === 'string' && method.length <= 64 ? `Manatee Wallet does not support ${method}.` : undefined));
  }
}

function readOptions(value: unknown): SigningOptions | { error: ProtocolError } {
  if (value === undefined) return { networkPassphrase: null, address: null };
  if (!isObject(value)) return { error: protocolError('invalid-xdr', undefined, 'opts must be an object.') };
  const passphrase = value['networkPassphrase'];
  const address = value['address'];
  if (passphrase !== undefined && typeof passphrase !== 'string') return { error: protocolError('network-mismatch') };
  if (address !== undefined && typeof address !== 'string') return { error: protocolError('address-mismatch') };
  return { networkPassphrase: passphrase ?? null, address: address ?? null };
}

// ---------- Messages to the site ----------

export type Outgoing =
  | { protocol: typeof PROTOCOL; type: 'ready'; versions: number[]; wallet: { name: string; rdns: string; version: string } }
  | { protocol: typeof PROTOCOL; type: 'event'; id: string; event: 'signed'; data: { signedTxXdr: string; txHash: string } }
  | { protocol: typeof PROTOCOL; type: 'response'; id: string; result: Record<string, unknown>; error?: ProtocolError }
  | { protocol: typeof PROTOCOL; type: 'response'; id: string; error: ProtocolError }
  | { protocol: typeof PROTOCOL; type: 'closing' };

/** The answer to the request: a result, an error, or an error with what is known (a transaction sent that did not succeed). */
export type Answer = { readonly result: Record<string, unknown>; readonly error?: ProtocolError } | { readonly error: ProtocolError };

export const readyMessage = (): Outgoing => ({ protocol: PROTOCOL, type: 'ready', versions: [...VERSIONS], wallet: { ...WALLET } });

// ---------- Who may ask ----------

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Whether a site's origin (as the browser reports it) may send requests:
 * https anywhere; plain http only from this machine, and only off mainnet.
 * The opaque origin "null" (sandboxed frames, file:, data:) never.
 */
export function originAllowed(origin: string, network: NetworkId): boolean {
  if (origin === 'null') return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin || url.hostname === '') return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && network !== 'mainnet' && LOCAL_HOSTS.has(url.hostname);
}

/** The origin in three parts for display: scheme with any subdomains, the last two labels (in bold), and the port. */
export function originParts(origin: string): { lead: string; domain: string; port: string } {
  const url = new URL(origin);
  const host = url.hostname;
  const ip = /^[\d.]+$/.test(host) || host.startsWith('[');
  const labels = host.split('.');
  const cut = ip || labels.length <= 2 ? 0 : labels.length - 2;
  const sub = labels.slice(0, cut).join('.');
  return { lead: `${url.protocol}//${sub ? `${sub}.` : ''}`, domain: cut === 0 ? host : labels.slice(cut).join('.'), port: url.port ? `:${url.port}` : '' };
}

/** The site as named in sentences: its host and port, without the scheme. */
export function siteName(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}
