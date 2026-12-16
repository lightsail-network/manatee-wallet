import { describe, expect, it } from 'vitest';
import { muxAddress } from '@manatee/core';
import { MAINNET, TESTNET } from '../config/networks';
import { toBase64Url } from './base64url';
import {
  addContacts,
  byName,
  checkContactName,
  contactsJson,
  contactsText,
  isContact,
  matchContact,
  MAX_CONTACTS,
  planImport,
  readContactsFile,
  readContactsJson,
  readContactsText,
  type Contact,
} from './contacts';

const NETWORK = MAINNET.networkPassphrase;
const ALICE = 'GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM';
const BINANCE = 'GABFQIK63R2NETJM7T673EAMZN4RJLLGP3OFUEJU5SZVTGWUKULZJNL6';
const BOB = 'CBQHNAXSI55GX2GN6D67GK7BHVPSLJUGZQEU7WJ5LKR5PNUCGLIMAO4K';
const MUM = 'GCFONE23AB7Y6C5YZOMKUKGETPIAJA4QOYLS5VNS4JHBGKRZCPYHDLW7';
const SHOP = muxAddress(ALICE, 4417229n);
const SECRET = 'SADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP54X';

const contact = (name: string, address: string, memo = '', relay = memo !== ''): Contact => ({ name, address, relay, memo });

const SAVED: Contact[] = [
  contact('Alice', ALICE),
  contact('My Binance', BINANCE, '104472291'),
  contact('Bob', BOB),
  contact('Mum', MUM),
  contact('Coffee shop', SHOP),
];

/** A list's JSON with its members as given, to break one thing at a time. */
function doc(contacts: unknown[], top: Record<string, unknown> = {}): string {
  return JSON.stringify({ format: 'manatee-contacts', version: 1, network: NETWORK, contacts, ...top });
}

describe('the contacts format', () => {
  it('writes what section 16 shows, leaving out a switch that is off and an empty memo', () => {
    const json = contactsJson([contact('Alice', ALICE), contact('My Binance', BINANCE, '104472291'), contact('Exchange, no memo', MUM, '', true)], NETWORK);
    expect(json).toBe(
      '{"format":"manatee-contacts","version":1,"network":"Public Global Stellar Network ; September 2015","contacts":[' +
        `{"name":"Alice","address":"${ALICE}"},{"name":"My Binance","address":"${BINANCE}","relay":true,"memo":"104472291"},{"name":"Exchange, no memo","address":"${MUM}","relay":true}]}`,
    );
  });

  it('reads back what it writes, from the JSON, a file and a QR code text', () => {
    const list = [...SAVED, contact('媽媽 🌊', MUM, 'rent', true), contact('W', muxAddress(BOB, 58210n))];
    expect(readContactsJson(contactsJson(list, NETWORK), NETWORK)).toEqual({ ok: true, contacts: list });
    expect(readContactsFile(new TextEncoder().encode(contactsJson(list, NETWORK)), NETWORK)).toEqual({ ok: true, contacts: list });
    const text = contactsText(list, NETWORK);
    expect(text).toMatch(/^MANATEE-CONTACTS-1\.[A-Za-z0-9_-]+$/);
    expect(readContactsText(text, NETWORK)).toEqual({ ok: true, contacts: list });
  });

  it('takes an empty list, and 200 contacts within 90,000 characters of QR text', () => {
    expect(readContactsJson(doc([]), NETWORK)).toEqual({ ok: true, contacts: [] });
    const many = Array.from({ length: MAX_CONTACTS }, (_, i) => contact(`${'Long name '.repeat(3)}${String(i).padStart(9, '0')}`, MUM, `${'m'.repeat(25)}${String(i).padStart(3, '0')}`, true));
    const text = contactsText(many, NETWORK);
    expect(text.length).toBeLessThan(90_000);
    expect(readContactsText(text, NETWORK)).toEqual({ ok: true, contacts: many });
  });

  it('ignores members it does not know, in the list and in a contact', () => {
    expect(readContactsJson(doc([{ name: 'Alice', address: ALICE, colour: 'blue' }], { exportedAt: 1 }), NETWORK)).toEqual({ ok: true, contacts: [contact('Alice', ALICE)] });
  });

  it('says which network a good list for another network is for', () => {
    expect(readContactsText(contactsText(SAVED, TESTNET.networkPassphrase), NETWORK)).toEqual({ ok: false, reason: 'other-network', network: TESTNET.networkPassphrase });
  });

  const refused: [string, string][] = [
    ['not JSON', '{"format":'],
    ['a list, not an object', '[]'],
    ['null', 'null'],
    ['another format', doc([], { format: 'manatee-contact' })],
    ['another version', doc([], { version: 2 })],
    ['the version as text', doc([], { version: '1' })],
    ['no network', doc([], { network: undefined })],
    ['no contacts', doc([], { contacts: undefined })],
    ['contacts not a list', doc([], { contacts: {} })],
    ['201 contacts', doc(Array.from({ length: 201 }, (_, i) => ({ name: `C${i}`, address: MUM, relay: true, memo: String(i + 1) })))],
    ['a contact that is not an object', doc(['Alice'])],
    ['a contact that is a list', doc([[ALICE]])],
    ['no name', doc([{ address: ALICE }])],
    ['an empty name', doc([{ name: '', address: ALICE }])],
    ['41 code points', doc([{ name: 'a'.repeat(41), address: ALICE }])],
    ['white space before the name', doc([{ name: ' Alice', address: ALICE }])],
    ['white space after the name', doc([{ name: 'Alice ', address: ALICE }])],
    ['a control character', doc([{ name: 'Al\nice', address: ALICE }])],
    ['half a character', doc([{ name: 'Al\ud800ice', address: ALICE }])],
    ['a name that is a number', doc([{ name: 7, address: ALICE }])],
    ['no address', doc([{ name: 'Alice' }])],
    ['an address in small letters', doc([{ name: 'Alice', address: ALICE.toLowerCase() }])],
    ['an address with a space', doc([{ name: 'Alice', address: `${ALICE.slice(0, 20)} ${ALICE.slice(20)}` }])],
    ['a wrong checksum', doc([{ name: 'Alice', address: `${ALICE.slice(0, -1)}N` }])],
    ['a secret key', doc([{ name: 'Alice', address: SECRET }])],
    ['a relay that is not true or false', doc([{ name: 'Alice', address: ALICE, relay: 'true' }])],
    ['relay for a contract', doc([{ name: 'Bob', address: BOB, relay: true }])],
    ['a memo without relay', doc([{ name: 'Alice', address: ALICE, memo: '1' }])],
    ['a memo with relay off', doc([{ name: 'Alice', address: ALICE, relay: false, memo: '1' }])],
    ['an empty memo', doc([{ name: 'Alice', address: ALICE, relay: true, memo: '' }])],
    ['a memo that is a number', doc([{ name: 'Alice', address: ALICE, relay: true, memo: 1 }])],
    ['an ID memo of 2^64', doc([{ name: 'Alice', address: ALICE, relay: true, memo: '18446744073709551616' }])],
    ['a text memo of 29 bytes', doc([{ name: 'Alice', address: ALICE, relay: true, memo: 'é'.repeat(14) + 'x' }])],
    ['the same contact twice', doc([{ name: 'Alice', address: ALICE }, { name: 'Alice again', address: ALICE }])],
  ];
  it.each(refused)('refuses the whole list for %s', (_, json) => {
    expect(readContactsJson(json, NETWORK)).toEqual({ ok: false, reason: 'not-contacts' });
  });

  it('takes the largest ID memo, 28 bytes of text, a memo with leading zeros as text, and 40 emoji', () => {
    const list = [
      contact('Max', ALICE, '18446744073709551615'),
      contact('Text', MUM, 'é'.repeat(14)),
      contact('Zeros', MUM, '000123'),
      contact('🐋'.repeat(40), BINANCE),
    ];
    expect(readContactsJson(contactsJson(list, NETWORK), NETWORK)).toEqual({ ok: true, contacts: list });
  });

  it('refuses a QR text with another prefix, base64url that is not strict, or bytes that are not UTF-8', () => {
    const json = contactsJson(SAVED, NETWORK);
    const body = toBase64Url(new TextEncoder().encode(json));
    expect(readContactsText(`MANATEE-ADD-1.${body}`, NETWORK)).toEqual({ ok: false, reason: 'not-contacts' });
    expect(readContactsText(`manatee-contacts-1.${body}`, NETWORK)).toEqual({ ok: false, reason: 'not-contacts' });
    expect(readContactsText(ALICE, NETWORK)).toEqual({ ok: false, reason: 'not-contacts' });
    expect(readContactsText(`MANATEE-CONTACTS-1.${body}=`, NETWORK)).toEqual({ ok: false, reason: 'not-contacts' });
    expect(readContactsText(`MANATEE-CONTACTS-1.${body.replace(/-/g, '+')}+`, NETWORK)).toEqual({ ok: false, reason: 'not-contacts' });
    expect(readContactsText('MANATEE-CONTACTS-1.', NETWORK)).toEqual({ ok: false, reason: 'not-contacts' });
    expect(readContactsText(`MANATEE-CONTACTS-1.${toBase64Url(Uint8Array.of(0xff, 0xfe, 0x7b))}`, NETWORK)).toEqual({ ok: false, reason: 'not-contacts' });
    expect(readContactsFile(Uint8Array.of(0xc3, 0x28), NETWORK)).toEqual({ ok: false, reason: 'not-contacts' });
  });
});

describe('a contact as kept', () => {
  it('has a memo only with the switch on, and the switch only for a G or M address', () => {
    expect(isContact(contact('Alice', ALICE))).toBe(true);
    expect(isContact(contact('Shop', SHOP, '', true))).toBe(true);
    expect(isContact(contact('Alice', ALICE, '7', false))).toBe(false);
    expect(isContact(contact('Bob', BOB, '', true))).toBe(false);
    expect(isContact({ name: 'Alice', address: ALICE })).toBe(false);
  });

  it('takes a name of 1 to 40 characters, trimmed', () => {
    expect(checkContactName('  Alice ')).toEqual({ ok: true, name: 'Alice' });
    expect(checkContactName('   ')).toEqual({ ok: false, reason: 'empty' });
    expect(checkContactName('é'.repeat(40))).toEqual({ ok: true, name: 'é'.repeat(40) });
    expect(checkContactName('é'.repeat(41))).toEqual({ ok: false, reason: 'too-long' });
    expect(checkContactName('A\tB')).toEqual({ ok: false, reason: 'bad-characters' });
  });

  it('sorts by name', () => {
    expect(byName(SAVED).map((c) => c.name)).toEqual(['Alice', 'Bob', 'Coffee shop', 'Mum', 'My Binance']);
  });
});

describe('importing', () => {
  // The other device's list: Mum saved there as Mom, Binance with another memo.
  const INCOMING: Contact[] = [
    contact('Alice', ALICE),
    contact('Bob', BOB),
    contact('Mom', MUM),
    contact('My Binance', BINANCE, '5520193'),
    contact('Carol', 'GBXIMWUKPHTRPY5RHD53FZNZFFWWQJIDYCOAX5TTPE3UDOLC5AVDLYFB'),
    contact('Kraken', 'GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM', '88120334'),
  ];

  it('adds only what is not saved, by address and memo, and points out a name used for another', () => {
    const plan = planImport(SAVED, INCOMING);
    expect(plan.fresh).toEqual([
      { contact: INCOMING[3], clash: true },
      { contact: INCOMING[4], clash: false },
      { contact: INCOMING[5], clash: false },
    ]);
    expect(plan.already).toBe(3);
    expect(plan.room).toBe(195);
    expect(plan.onlyHere.map((c) => c.name)).toEqual(['My Binance', 'Coffee shop']);
  });

  it('keeps the saved name and switch of a contact it has', () => {
    const added = addContacts(SAVED, [contact('Mom', MUM, '', true), INCOMING[4]!]);
    expect(added).toEqual([...SAVED, INCOMING[4]]);
  });

  it('counts the room left, and refuses to go over 200', () => {
    const full = Array.from({ length: 198 }, (_, i) => contact(`C${i}`, MUM, String(i + 1)));
    expect(planImport(full, INCOMING).room).toBe(2);
    expect(addContacts(full, INCOMING.slice(4))).toHaveLength(200);
    expect(addContacts(full, INCOMING.slice(3))).toBeNull();
  });
});

describe('the name on Send', () => {
  const list = [...SAVED, contact('Binance, no memo', BINANCE, '', true)];
  const at = (address: string | null, relay = false, memo = '') => matchContact(list, { address, relay, memo })?.name ?? null;

  it('matches an address with no memo saved, whatever the switch and memo', () => {
    expect(at(ALICE)).toBe('Alice');
    expect(at(ALICE, true, '55')).toBe('Alice');
    expect(at(BOB)).toBe('Bob');
  });

  it('matches an M address with its ID, not the account under it', () => {
    expect(at(SHOP)).toBe('Coffee shop');
    expect(at(muxAddress(ALICE, 1n))).toBeNull();
  });

  it('matches a contact with a memo only with the switch on and the same memo', () => {
    expect(at(BINANCE, true, '104472291')).toBe('My Binance');
    expect(at(BINANCE, false, '104472291')).toBe('Binance, no memo');
    expect(at(BINANCE, true, '1044722')).toBe('Binance, no memo');
    expect(matchContact(SAVED, { address: BINANCE, relay: false, memo: '' })).toBeNull();
    expect(matchContact(SAVED, { address: BINANCE, relay: true, memo: '' })).toBeNull();
  });

  it('matches nothing before the address is complete and valid', () => {
    expect(at(null)).toBeNull();
  });
});
