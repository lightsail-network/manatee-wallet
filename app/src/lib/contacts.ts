// Saved addresses, and the format that moves them to another device
// (spec/formats.md section 16): the same JSON in a file, or behind a prefix
// in base64url as the text of a QR code. Also the rules the screens share:
// when two contacts are the same, what an import adds, and which contact an
// address on Send is.

import { validPaymentMemo } from '@manatee/chain';
import { checkDestination, normalizeAddress } from './address';
import { fromBase64Url, toBase64Url } from './base64url';

export const CONTACTS_FORMAT = 'manatee-contacts';
export const CONTACTS_VERSION = 1;
export const CONTACTS_PREFIX = 'MANATEE-CONTACTS-1.';
export const CONTACTS_FILE_NAME = 'manatee-contacts.json';
/** The most contacts a device keeps, and a list may hold. */
export const MAX_CONTACTS = 200;
/** The longest name, in code points. */
export const MAX_NAME = 40;

export interface Contact {
  name: string;
  /** G, M, C or W, as checked on Send. */
  address: string;
  /** Send's switch: through the Relay account, as a classic payment. Only for a G or M address. */
  relay: boolean;
  /** Only with `relay`: an ID or text memo. Empty for none. */
  memo: string;
}

export type NameCheck = { ok: true; name: string } | { ok: false; reason: 'empty' | 'too-long' | 'bad-characters' };

/** A name as typed: white space at either end is dropped; 1 to 40 code points, no control characters. */
export function checkContactName(raw: string): NameCheck {
  const name = raw.trim();
  if (!name) return { ok: false, reason: 'empty' };
  // Control characters, and halves of a character that UTF-8 cannot hold.
  if (/[\p{Cc}\p{Cs}]/u.test(name)) return { ok: false, reason: 'bad-characters' };
  if ([...name].length > MAX_NAME) return { ok: false, reason: 'too-long' };
  return { ok: true, name };
}

/** A G or M address: one that can go through the Relay account and carry a memo. */
export function takesRelay(address: string): boolean {
  return address.startsWith('G') || address.startsWith('M');
}

function validName(name: unknown): name is string {
  return typeof name === 'string' && checkContactName(name).ok && name === name.trim();
}

/** As written in the list: capitals, no spaces, and an address Send takes. */
function validAddress(address: unknown): address is string {
  return typeof address === 'string' && normalizeAddress(address) === address && checkDestination(address).ok;
}

/** An ID memo below 2^64 without leading zeros, or else 1 to 28 bytes of text. */
function validMemo(memo: string): boolean {
  return memo !== '' && !/\p{Cs}/u.test(memo) && validPaymentMemo(memo);
}

/** A contact as the wallet keeps it (storage, the screens). */
export function isContact(value: unknown): value is Contact {
  if (!isObject(value)) return false;
  const { name, address, relay, memo } = value;
  if (!validName(name) || !validAddress(address) || typeof relay !== 'boolean' || typeof memo !== 'string') return false;
  if (relay && !takesRelay(address)) return false;
  return memo === '' || (relay && validMemo(memo));
}

/** Two contacts are the same when their address and memo are; the name and the switch do not count. */
export function sameContact(a: Pick<Contact, 'address' | 'memo'>, b: Pick<Contact, 'address' | 'memo'>): boolean {
  return a.address === b.address && a.memo === b.memo;
}

/** Sorted for showing: by name, as the person's language sorts. */
export function byName(contacts: readonly Contact[]): Contact[] {
  return [...contacts].sort((a, b) => a.name.localeCompare(b.name) || a.address.localeCompare(b.address) || a.memo.localeCompare(b.memo));
}

// ---------- The format ----------

/** The JSON of a file, and of a QR code. */
export function contactsJson(contacts: readonly Contact[], networkPassphrase: string): string {
  return JSON.stringify({
    format: CONTACTS_FORMAT,
    version: CONTACTS_VERSION,
    network: networkPassphrase,
    contacts: contacts.map((c) => ({
      name: c.name,
      address: c.address,
      ...(c.relay ? { relay: true } : {}),
      ...(c.relay && c.memo ? { memo: c.memo } : {}),
    })),
  });
}

/** The text of a QR code: the prefix, then the JSON's UTF-8 in base64url. Long ones are shown in parts (section 15). */
export function contactsText(contacts: readonly Contact[], networkPassphrase: string): string {
  return CONTACTS_PREFIX + toBase64Url(new TextEncoder().encode(contactsJson(contacts, networkPassphrase)));
}

export type ContactsRead =
  | { ok: true; contacts: Contact[] }
  /** Not this format, or something in it does not match: the whole list is refused. */
  | { ok: false; reason: 'not-contacts' }
  /** A good list for another network; `network` is its passphrase. */
  | { ok: false; reason: 'other-network'; network: string };

const NOT_CONTACTS = { ok: false, reason: 'not-contacts' } as const;

/** One contact of a list, or null: `relay` and `memo` are optional there. */
function readContact(value: unknown): Contact | null {
  if (!isObject(value)) return null;
  const { name, address, relay, memo } = value;
  if (relay !== undefined && typeof relay !== 'boolean') return null;
  if (memo !== undefined && typeof memo !== 'string') return null;
  const contact = { name, address, relay: relay === true, memo: memo ?? '' };
  // An empty memo is not a memo: it is left out instead.
  if (memo === '') return null;
  return isContact(contact) ? contact : null;
}

/** A list's JSON. Anything that does not match refuses the whole list. */
export function readContactsJson(json: string, networkPassphrase: string): ContactsRead {
  let doc: unknown;
  try {
    doc = JSON.parse(json);
  } catch {
    return NOT_CONTACTS;
  }
  if (!isObject(doc)) return NOT_CONTACTS;
  const { format, version, network, contacts } = doc;
  if (format !== CONTACTS_FORMAT || version !== CONTACTS_VERSION || typeof network !== 'string') return NOT_CONTACTS;
  if (!Array.isArray(contacts) || contacts.length > MAX_CONTACTS) return NOT_CONTACTS;
  const list: Contact[] = [];
  for (const item of contacts) {
    const contact = readContact(item);
    // A list holds each contact once.
    if (!contact || list.some((c) => sameContact(c, contact))) return NOT_CONTACTS;
    list.push(contact);
  }
  if (network !== networkPassphrase) return { ok: false, reason: 'other-network', network };
  return { ok: true, contacts: list };
}

/** A file's bytes: the JSON in UTF-8. */
export function readContactsFile(bytes: Uint8Array, networkPassphrase: string): ContactsRead {
  const json = utf8(bytes);
  return json === null ? NOT_CONTACTS : readContactsJson(json, networkPassphrase);
}

/** A QR code's text (the parts already joined). */
export function readContactsText(text: string, networkPassphrase: string): ContactsRead {
  if (!text.startsWith(CONTACTS_PREFIX)) return NOT_CONTACTS;
  const bytes = fromBase64Url(text.slice(CONTACTS_PREFIX.length));
  return bytes === null ? NOT_CONTACTS : readContactsFile(bytes, networkPassphrase);
}

function utf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------- Importing ----------

export interface ImportPlan {
  /** In the list and not saved here, in the list's order. `clash`: a saved contact has this name, for another address or memo. */
  fresh: { contact: Contact; clash: boolean }[];
  /** In the list and saved here already, under whatever name. */
  already: number;
  /** How many more this device can keep. */
  room: number;
  /** Saved here and not in the list. */
  onlyHere: Contact[];
}

/** What an import would do. It only adds: nothing saved is changed or deleted, names included. */
export function planImport(saved: readonly Contact[], incoming: readonly Contact[]): ImportPlan {
  const fresh = incoming
    .filter((c) => !saved.some((s) => sameContact(s, c)))
    .map((contact) => ({ contact, clash: saved.some((s) => s.name === contact.name && !sameContact(s, contact)) }));
  return {
    fresh,
    already: incoming.length - fresh.length,
    room: Math.max(0, MAX_CONTACTS - saved.length),
    onlyHere: saved.filter((s) => !incoming.some((c) => sameContact(s, c))),
  };
}

/** The saved contacts with the chosen new ones after them; null when that is over the limit. */
export function addContacts(saved: readonly Contact[], chosen: readonly Contact[]): Contact[] | null {
  const added = [...saved];
  for (const contact of chosen) if (!added.some((c) => sameContact(c, contact))) added.push(contact);
  return added.length > MAX_CONTACTS ? null : added;
}

// ---------- Send ----------

/**
 * The saved contact a complete, valid address on Send is; null for an
 * address that is not (yet). A contact without a memo matches the address
 * alone (an M address with its ID). One with a memo matches only with the
 * switch on and the same memo: the memo is never filled in from an address,
 * since an exchange's deposit address is shared by all its customers.
 */
export function matchContact(contacts: readonly Contact[], to: { address: string | null; relay: boolean; memo: string }): Contact | null {
  if (to.address === null) return null;
  const memo = to.relay ? to.memo : '';
  return (
    (memo ? contacts.find((c) => c.address === to.address && c.memo === memo) : undefined) ??
    contacts.find((c) => c.address === to.address && c.memo === '') ??
    null
  );
}
