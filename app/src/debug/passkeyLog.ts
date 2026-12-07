// Diagnostics for passkey problems on real devices, where there is no
// developer console. Off until a page is opened with ?debug; then every
// WebAuthn ceremony is described here (and in console.info). Never anything
// secret: no PRF bytes, keys, signatures, user handles, challenges or whole
// credential ids. Ships in every build and does nothing while off.

import { toBase64Url } from '../lib/base64url';

const STORAGE_KEY = 'manatee-debug';
const LIMIT = 200;

let on = false;
let version = 0;
const entries: LogEntry[] = [];
const listeners = new Set<() => void>();

export type CeremonyKind = 'create' | 'get';

export interface CeremonyEntry {
  type: 'ceremony';
  at: number;
  kind: CeremonyKind;
  purpose: string;
  start: string;
  rpId: string;
  /** Short form of each credential id asked for (allowCredentials or excludeCredentials). */
  credentials: string[];
  extensions: string[];
  algorithms?: number[];
  userVerification: string;
  /** Filled when the ceremony ends. */
  result?: string;
  error?: { name: string; message: string };
  ms?: number;
  returned?: ReturnedCredential;
}

/** What came back, described: never the bytes of anything secret. */
export interface ReturnedCredential {
  id: string;
  attachment: string;
  flags: string;
  prf: string;
  signatureLength?: number;
  userHandle?: boolean;
  algorithm?: number | null;
  prfEnabled?: boolean | null;
}

export interface NoteEntry {
  type: 'note';
  at: number;
  text: string;
}

export type LogEntry = CeremonyEntry | NoteEntry;

/** Reads ?debug / ?debug=1 / ?debug=0 into this tab's session, and takes it out of the address. */
export function initDebugFromUrl(): void {
  try {
    on = sessionStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    on = false;
  }
  if (typeof location === 'undefined') return;
  const url = new URL(location.href);
  if (!url.searchParams.has('debug')) return;
  setDebug(url.searchParams.get('debug') !== '0');
  url.searchParams.delete('debug');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}

export function setDebug(value: boolean): void {
  on = value;
  try {
    if (value) sessionStorage.setItem(STORAGE_KEY, '1');
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage refused: on for this page only.
  }
  emit();
}

export function debugOn(): boolean {
  return on;
}

/** The first 8 base64url characters and the length in bytes: enough to tell passkeys apart, not to name one. */
export function shortId(bytes: Uint8Array | null | undefined): string {
  if (!bytes) return 'none';
  return `${toBase64Url(bytes).slice(0, 8)}…(${bytes.length})`;
}

/** The authenticator data's flags by name (byte 32). */
export function flagsOf(authenticatorData: Uint8Array | null): string {
  const f = authenticatorData && authenticatorData.length > 32 ? authenticatorData[32]! : null;
  if (f === null) return 'unknown';
  const names: [number, string][] = [
    [0x01, 'UP'],
    [0x04, 'UV'],
    [0x08, 'BE'],
    [0x10, 'BS'],
    [0x40, 'AT'],
    [0x80, 'ED'],
  ];
  return names.filter(([bit]) => f & bit).map(([, name]) => name).join(' ') || 'none';
}

/** Starts a ceremony entry; null while off. Finish it with endCeremony. */
export function beginCeremony(entry: Omit<CeremonyEntry, 'type' | 'at'>): CeremonyEntry | null {
  if (!on) return null;
  return { type: 'ceremony', at: Date.now(), ...entry };
}

/** Ends a ceremony entry (its duration, what came back and any error already set) and keeps it. */
export function endCeremony(entry: CeremonyEntry | null, result: string): void {
  if (!entry) return;
  entry.result = result;
  push(entry);
}

/** A line of text (the wallet's own diagnostics), already free of secrets. */
export function debugNote(text: string): void {
  if (!on) return;
  push({ type: 'note', at: Date.now(), text });
}

export function logEntries(): readonly LogEntry[] {
  return entries;
}

export function clearLog(): void {
  entries.length = 0;
  emit();
}

/** Changes whenever the log or the switch does, for useSyncExternalStore. */
export function logVersion(): number {
  return version;
}

export function subscribeLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function now(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

function push(entry: LogEntry): void {
  entries.push(entry);
  if (entries.length > LIMIT) entries.splice(0, entries.length - LIMIT);
  console.info(`Manatee debug: ${formatEntry(entry)}`);
  emit();
}

function emit(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function time(at: number): string {
  const d = new Date(at);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** One entry as plain text. */
export function formatEntry(entry: LogEntry): string {
  if (entry.type === 'note') return `${time(entry.at)} note ${entry.text}`;
  const ask = [
    `${time(entry.at)} ${entry.kind} ${entry.purpose} [${entry.start}]`,
    `rp=${entry.rpId}`,
    `creds=[${entry.credentials.join(', ')}]`,
    `ext=${entry.extensions.join('+') || 'none'}`,
    ...(entry.algorithms ? [`alg=${entry.algorithms.join(',')}`] : []),
    `uv=${entry.userVerification}`,
  ].join(' ');
  const end = [`-> ${entry.result ?? 'pending'}`, ...(entry.ms === undefined ? [] : [`${entry.ms}ms`])];
  if (entry.error) end.push(`${entry.error.name}: ${entry.error.message}`);
  const r = entry.returned;
  if (r) {
    end.push(`id=${r.id}`, `att=${r.attachment}`, `flags=${r.flags}`, `prf=${r.prf}`);
    if (r.signatureLength !== undefined) end.push(`sig=${r.signatureLength}`);
    if (r.userHandle !== undefined) end.push(`userHandle=${r.userHandle ? 'yes' : 'no'}`);
    if (r.algorithm !== undefined) end.push(`alg=${r.algorithm ?? 'unknown'}`);
    if (r.prfEnabled !== undefined) end.push(`prf.enabled=${r.prfEnabled ?? 'unsaid'}`);
  }
  return `${ask} ${end.join(' ')}`;
}

/** The whole log, newest first, as plain text. */
export function formatLog(): string {
  return [...entries].reverse().map(formatEntry).join('\n');
}
