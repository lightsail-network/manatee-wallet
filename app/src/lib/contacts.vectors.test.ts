// spec/vectors/contacts.json, made by the code it checks. To write it again
// after a change to the format: npx vitest run src/lib/contacts.vectors.test.ts -u

import { describe, expect, it } from 'vitest';
import { muxAddress } from '@manatee/core';
import { MAINNET, TESTNET } from '../config/networks';
import { qrTexts } from '../design/components/QrCode';
import { contactsJson, contactsText, readContactsJson, readContactsText, type Contact } from './contacts';
import { PartCollector } from './qrParts';

const FILE = '../../../spec/vectors/contacts.json';
const NETWORK = MAINNET.networkPassphrase;

const ALICE = 'GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM';
const BINANCE = 'GABFQIK63R2NETJM7T673EAMZN4RJLLGP3OFUEJU5SZVTGWUKULZJNL6';
const BOB = 'CBQHNAXSI55GX2GN6D67GK7BHVPSLJUGZQEU7WJ5LKR5PNUCGLIMAO4K';
const MUM = 'GCFONE23AB7Y6C5YZOMKUKGETPIAJA4QOYLS5VNS4JHBGKRZCPYHDLW7';

/** Short enough for one code. */
const LIST: Contact[] = [
  { name: 'Alice', address: ALICE, relay: false, memo: '' },
  { name: 'My Binance', address: BINANCE, relay: true, memo: '104472291' },
  { name: '媽媽', address: MUM, relay: true, memo: '' },
  { name: 'Café', address: muxAddress(ALICE, 4417229n), relay: false, memo: '' },
];

/** Long enough for a series of codes. */
const LONG: Contact[] = [
  ...LIST,
  { name: 'Bob', address: BOB, relay: false, memo: '' },
  { name: 'Rent 🏠', address: MUM, relay: true, memo: 'flat 4B, June' },
  { name: 'Bob’s app', address: muxAddress(BOB, 58210n), relay: false, memo: '' },
  ...Array.from({ length: 33 }, (_, i) => ({ name: `Customer ${i + 1}`, address: BINANCE, relay: true, memo: String(1_000_000 + i * 7919) })),
];

/** As the list writes a contact. */
const written = (c: Contact) => ({ name: c.name, address: c.address, ...(c.relay ? { relay: true } : {}), ...(c.memo ? { memo: c.memo } : {}) });

function example(contacts: Contact[]) {
  const text = contactsText(contacts, NETWORK);
  return { contacts: contacts.map(written), json: contactsJson(contacts, NETWORK), qr_text: text, qr_parts: qrTexts(text) };
}

const doc = (contacts: unknown[], top: Record<string, unknown> = {}) => JSON.stringify({ format: 'manatee-contacts', version: 1, network: NETWORK, contacts, ...top });

const REFUSED: { description: string; json: string; reason: 'not-contacts' | 'other-network' }[] = [
  { description: 'Another version', json: doc([], { version: 2 }), reason: 'not-contacts' },
  { description: 'A list for another network (Testnet): good, but not for this wallet', json: contactsJson(LIST.slice(0, 2), TESTNET.networkPassphrase), reason: 'other-network' },
  { description: '201 contacts', json: doc(Array.from({ length: 201 }, (_, i) => ({ name: `Customer ${i + 1}`, address: BINANCE, relay: true, memo: String(i + 1) }))), reason: 'not-contacts' },
  { description: 'A name with white space at its end', json: doc([{ name: 'Alice ', address: ALICE }]), reason: 'not-contacts' },
  { description: 'A name of 41 code points', json: doc([{ name: 'a'.repeat(41), address: ALICE }]), reason: 'not-contacts' },
  { description: 'A name with a control character', json: doc([{ name: 'Al\tice', address: ALICE }]), reason: 'not-contacts' },
  { description: 'An address in small letters', json: doc([{ name: 'Alice', address: ALICE.toLowerCase() }]), reason: 'not-contacts' },
  { description: 'An address with a wrong checksum', json: doc([{ name: 'Alice', address: `${ALICE.slice(0, -1)}N` }]), reason: 'not-contacts' },
  { description: 'relay for a C address', json: doc([{ name: 'Bob', address: BOB, relay: true }]), reason: 'not-contacts' },
  { description: 'A memo without relay', json: doc([{ name: 'My Binance', address: BINANCE, memo: '104472291' }]), reason: 'not-contacts' },
  { description: 'An empty memo', json: doc([{ name: 'My Binance', address: BINANCE, relay: true, memo: '' }]), reason: 'not-contacts' },
  { description: 'An ID memo of 2^64', json: doc([{ name: 'My Binance', address: BINANCE, relay: true, memo: '18446744073709551616' }]), reason: 'not-contacts' },
  { description: 'A text memo of 29 bytes', json: doc([{ name: 'My Binance', address: BINANCE, relay: true, memo: 'x'.repeat(29) }]), reason: 'not-contacts' },
  { description: 'The same address and memo twice, under two names', json: doc([{ name: 'Alice', address: ALICE }, { name: 'Alicia', address: ALICE }]), reason: 'not-contacts' },
];

function build() {
  return {
    format: 'manatee-wallet-test-vectors',
    format_version: 1,
    spec: 'spec/formats.md, draft v1',
    generator: 'app/src/lib/contacts.vectors.test.ts',
    conventions:
      'Text fields are the exact strings (non-ASCII written as JSON \\u escapes). Addresses are Stellar strkeys. json is the file and the JSON in the QR text, byte for byte as the wallet writes it; a reader takes any JSON with the same members. qr_parts is what the wallet shows: qr_text itself up to 800 characters, else its parts by section 15 (pieces of 480 characters, or longer where that would take over 100 parts).',
    description:
      'Section 16: a list of contacts as a file and as a QR code, one long enough for a series of codes, and lists a reader refuses whole. reason is what the reference implementation reports (app/src/lib/contacts.ts): not-contacts, or other-network for a good list of another network.',
    network_passphrase: NETWORK,
    list: example(LIST),
    long_list: example(LONG),
    refused: REFUSED,
  };
}

/** As the other vectors are written (packages/core/scripts/vectors.ts). */
function serialise(value: unknown): string {
  return `${JSON.stringify(value, null, 2).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;
}

describe('spec/vectors/contacts.json', () => {
  // The file is checked against what the code makes; the rest reads that back.
  it('is what the code makes', async () => {
    await expect(serialise(build())).toMatchFileSnapshot(FILE);
  });

  it('reads back: the JSON and the QR text to the contacts, the parts to the text', () => {
    const file = JSON.parse(serialise(build())) as ReturnType<typeof build>;
    for (const [example, contacts] of [[file.list, LIST], [file.long_list, LONG]] as const) {
      expect(readContactsJson(example.json, file.network_passphrase)).toEqual({ ok: true, contacts });
      expect(readContactsText(example.qr_text, file.network_passphrase)).toEqual({ ok: true, contacts });
      if (example.qr_parts.length === 1) {
        expect(example.qr_parts).toEqual([example.qr_text]);
        continue;
      }
      const collector = new PartCollector();
      const results = [...example.qr_parts].reverse().map((part) => collector.add(part));
      expect(results.at(-1)).toEqual({ kind: 'complete', text: example.qr_text });
    }
    expect(file.list.qr_parts).toHaveLength(1);
    expect(file.long_list.qr_parts.length).toBeGreaterThan(1);
  });

  it('refuses each refused list for the reason given', () => {
    const file = JSON.parse(serialise(build())) as ReturnType<typeof build>;
    for (const { json, reason } of file.refused) expect(readContactsJson(json, file.network_passphrase)).toMatchObject({ ok: false, reason });
  });
});
