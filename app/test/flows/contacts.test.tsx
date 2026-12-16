import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { contactsJson, contactsText, readContactsJson, readContactsText, type Contact } from '../../src/lib/contacts';
import { MAINNET, TESTNET } from '../../src/config/networks';
import { SAMPLE_ACCOUNT, SAMPLE_CONTACTS, sampleContacts } from '../../src/wallet/mock/fixtures';
import { qrTexts } from '../../src/design/components/QrCode';
import { click, heading, renderApp, tapPasskey, type } from '../renderApp';

const BINANCE = 'GABFQIK63R2NETJM7T673EAMZN4RJLLGP3OFUEJU5SZVTGWUKULZJNL6';
const BOB = 'CBQHNAXSI55GX2GN6D67GK7BHVPSLJUGZQEU7WJ5LKR5PNUCGLIMAO4K';
const RAY = 'GD6WU64OEP5C4LRBH6NK3MHYIA2ADN6K6II6EXPNVUR3ERBXT4AN4ACD';
const WITH_CONTACTS = { signedIn: true, contacts: SAMPLE_CONTACTS } as const;

afterEach(() => vi.restoreAllMocks());

/** The name at the end of the To line on Send. */
const savedName = () => document.querySelector('#to-contact')?.textContent ?? '';
const sheet = () => within(screen.getByRole('dialog'));

describe('Settings → Contacts', () => {
  it('is a row of Settings → Other, and adds an address with the switch and memo', async () => {
    const { service } = renderApp('/settings', { signedIn: true });
    await heading('Settings');
    await click('Contacts', 'link');
    await heading('Contacts');
    expect(screen.getByText('No saved addresses yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Export/ })).toBeNull();

    await click('Add an address');
    await sheet().findByRole('heading', { name: 'Add an address' });
    // No switch until the address is a G or M one.
    expect(screen.queryByRole('switch')).toBeNull();
    await click('Save');
    expect(screen.getByText('Enter a name.')).toBeTruthy();
    expect(screen.getByText('Enter an address.')).toBeTruthy();
    type('Name', '  My Binance ');
    type('Address', BINANCE.toLowerCase());
    fireEvent.click(screen.getByRole('switch', { name: 'To an exchange, or with a memo' }));
    type('Memo', '104472291');
    await click('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('My Binance')).toBeTruthy();
    expect(screen.getByText('GABF…JNL6 · Memo 104472291')).toBeTruthy();
    expect(await service.getContacts()).toEqual([{ name: 'My Binance', address: BINANCE, relay: true, memo: '104472291' }]);
  });

  it('keeps one contact per address and memo, and edits and deletes', async () => {
    const { service } = renderApp('/settings/contacts', WITH_CONTACTS);
    await heading('Contacts');
    await click('Add an address');
    type('Name', 'Alice again');
    type('Address', SAMPLE_ACCOUNT);
    await click('Save');
    expect(await screen.findByText('Already saved as Alice.')).toBeTruthy();
    await click('Cancel');

    await click('Edit Bob');
    await sheet().findByRole('heading', { name: 'Edit Bob' });
    // A contract address: no switch.
    expect(screen.queryByRole('switch')).toBeNull();
    type('Name', 'Bob’s app');
    await click('Save');
    await screen.findByText('Bob’s app');

    await click('Edit Mum');
    await click('Delete');
    await sheet().findByRole('heading', { name: 'Delete Mum?' });
    await click('Delete');
    await waitFor(() => expect(screen.queryByText('Mum')).toBeNull());
    expect((await service.getContacts()).map((c) => c.name)).toEqual(['Alice', 'My Binance', 'Bob’s app', 'Coffee shop']);
  });

  it('cannot add one more at the limit', async () => {
    renderApp('/settings/contacts', { signedIn: true, contacts: sampleContacts(200) });
    await heading('Contacts');
    expect(((await screen.findByRole('button', { name: 'Add an address' })) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('200 contacts is the limit.')).toBeTruthy();
  });
});

describe('contacts on Send', () => {
  it('fills the address, the switch and the memo from one tap, and names the contact on Send and Review', async () => {
    renderApp('/send', WITH_CONTACTS);
    await heading('Send XLM');
    await click('Contacts');
    await sheet().findByRole('heading', { name: 'Contacts' });
    fireEvent.click(sheet().getByRole('button', { name: /My Binance/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((screen.getByLabelText('To') as HTMLTextAreaElement).value).toBe(BINANCE);
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText(/^Memo/) as HTMLInputElement).value).toBe('104472291');
    expect(savedName()).toBe('MMy Binance');
    // The exchange tag stays by "To".
    expect(document.querySelector('.to-heading .exchange-tag')?.textContent).toBe('Binance');

    type('Amount', '150');
    await click('Review');
    await heading('You are sending');
    await waitFor(() => expect(document.querySelector('.to .saved-name')?.textContent).toBe('MMy Binance'));
    expect(document.querySelector('.to .addr-text')?.textContent).toBe(BINANCE);
  });

  it('names a saved address typed in full, and never fills in a memo', async () => {
    renderApp('/send', WITH_CONTACTS);
    await heading('Send XLM');
    type('To', BOB.slice(0, 40));
    expect(savedName()).toBe('');
    type('To', BOB);
    expect(savedName()).toBe('BBob');
    // An exchange saved with its memo: the address alone is not the contact.
    type('To', BINANCE);
    expect(savedName()).toBe('');
    expect((screen.getByLabelText(/^Memo/) as HTMLInputElement).value).toBe('');
    type('Memo', '104472291');
    expect(savedName()).toBe('MMy Binance');
    type('Memo', '1044722');
    expect(savedName()).toBe('');
  });

  it('says so when nothing is saved yet', async () => {
    renderApp('/send', { signedIn: true });
    await heading('Send XLM');
    await click('Contacts');
    expect(await sheet().findByText('No saved addresses yet.')).toBeTruthy();
  });
});

describe('saving an address after a send', () => {
  async function send(to: string, memo?: string) {
    await heading('Send XLM');
    await screen.findByText('1,284.50 XLM');
    type('To', to);
    if (memo !== undefined) {
      const relay = await screen.findByRole('switch');
      if (relay.getAttribute('aria-checked') !== 'true') fireEvent.click(relay);
      type(/^Memo/, memo);
    }
    type('Amount', '60');
    await click('Review');
    await heading('You are sending');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Sent');
  }

  it('saves the address with the switch and memo as they were sent', async () => {
    const { service } = renderApp('/send', WITH_CONTACTS);
    await send(RAY, '7731');
    await click('Save address');
    await sheet().findByRole('heading', { name: 'Save address' });
    expect((screen.getByLabelText('Address') as HTMLTextAreaElement).value).toBe(RAY);
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText('Memo') as HTMLInputElement).value).toBe('7731');
    type('Name', 'Ray');
    await click('Save');
    expect(await screen.findByText('Saved as Ray.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save address' })).toBeNull();
    expect((await service.getContacts()).at(-1)).toEqual({ name: 'Ray', address: RAY, relay: true, memo: '7731' });
  });

  it('offers nothing for a saved address', async () => {
    renderApp('/send', WITH_CONTACTS);
    await send(SAMPLE_ACCOUNT);
    expect(screen.queryByRole('button', { name: 'Save address' })).toBeNull();
  });

  it('offers nothing when contacts are full', async () => {
    renderApp('/send', { signedIn: true, contacts: sampleContacts(200) });
    await send(RAY);
    expect(screen.queryByRole('button', { name: 'Save address' })).toBeNull();
  });
});

describe('export and import', () => {
  it('shows every contact as a QR code, or saves them as a file', async () => {
    const created: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      created.push(blob);
      return 'blob:contacts';
    });
    URL.revokeObjectURL = vi.fn();
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('manatee-contacts.json');
    });
    renderApp('/settings/contacts', WITH_CONTACTS);
    await heading('Contacts');
    await click('Export');
    await sheet().findByRole('heading', { name: 'Export 5 contacts' });
    await click('Save file');
    expect(clicked).toHaveBeenCalledOnce();
    expect(readContactsJson(await created[0]!.text(), MAINNET.networkPassphrase)).toEqual({ ok: true, contacts: SAMPLE_CONTACTS });
    expect(await screen.findByText('Saved manatee-contacts.json.')).toBeTruthy();

    await click('Export');
    await click('Show QR code');
    await heading('Scan on the other device');
    expect(screen.getByText('Contacts → Import there.')).toBeTruthy();
    expect(document.querySelector('.qr-block svg')).toBeTruthy();
  });

  it('reads the other device’s code, adds what is new, and offers back what only this device has', async () => {
    const { service } = renderApp('/settings/contacts', WITH_CONTACTS);
    await heading('Contacts');
    await click('Import');
    await click('Scan QR code');
    await heading('Scan the QR code');
    await click('Point the camera at the QR code');
    await heading('Import contacts');
    await screen.findByText('Already saved');
    const counts = [...document.querySelectorAll('.kv dd')].map((dd) => dd.textContent);
    expect(counts).toEqual(['4', '3']);
    expect(screen.getAllByText('Name already used here')).toHaveLength(1);
    expect(screen.getAllByRole('checkbox').every((box) => (box as HTMLInputElement).checked)).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Lena/ }));
    await click('Add 3 contacts');
    await heading('Contacts');
    expect(screen.getByText('Added 3 contacts.')).toBeTruthy();
    // Mum stays Mum (the other device's Mom); My Binance with the other memo is added beside it.
    expect(await screen.findByText('Mum')).toBeTruthy();
    expect(screen.queryByText('Mom')).toBeNull();
    expect(screen.getAllByText('My Binance')).toHaveLength(2);
    expect((await service.getContacts()).length).toBe(8);

    expect(screen.getByText('2 only on this device')).toBeTruthy();
    await click('Show QR code');
    await heading('Scan on the other device');
    expect(screen.getByText('The ones it does not have yet.')).toBeTruthy();
  });

  it('waits until enough are left out to stay within 200', async () => {
    renderApp('/settings/contacts/scan', { signedIn: true, contacts: sampleContacts(198) });
    await heading('Scan the QR code');
    await click('Point the camera at the QR code');
    await heading('Import contacts');
    await screen.findByText('Already saved');
    expect(screen.getByRole('alert').textContent).toBe('200 contacts is the limit. Leave out 2.');
    const add = () => screen.getByRole('button', { name: /^Add/ }) as HTMLButtonElement;
    expect(add().disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Carol/ }));
    expect(add().disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Kraken/ }));
    expect(add().disabled).toBe(false);
    expect(add().textContent).toBe('Add 2 contacts');
    expect(screen.queryByRole('alert')?.textContent ?? '').toBe('');
  });

  it('refuses a code that is not a list of contacts', async () => {
    const { service } = renderApp('/settings/contacts/scan', WITH_CONTACTS);
    vi.spyOn(service, 'sampleQr').mockResolvedValue(SAMPLE_ACCOUNT);
    await heading('Scan the QR code');
    await click('Point the camera at the QR code');
    expect(await screen.findByText('Not a contacts file.')).toBeTruthy();
  });

  it('takes a file, and refuses one that is not a list or is for another network', async () => {
    renderApp('/settings/contacts', WITH_CONTACTS);
    await heading('Contacts');
    await click('Import');
    const input = () => screen.getByLabelText('Choose file', { selector: 'input' });
    const choose = (text: string) => fireEvent.change(input(), { target: { files: [new File([text], 'manatee-contacts.json', { type: 'application/json' })] } });

    choose('{"format":"manatee-contacts"}');
    expect(await sheet().findByText('Not a contacts file.')).toBeTruthy();
    choose(contactsJson(SAMPLE_CONTACTS, TESTNET.networkPassphrase));
    expect(await sheet().findByText('These are Testnet contacts.')).toBeTruthy();

    const other: Contact[] = [{ name: 'Lena', address: 'GDNW7VGTMYOMIFAEQDKK27U7YHQQPGUUIJGOWFU5PBVLTMY2WWZKQCAU', relay: false, memo: '' }, ...SAMPLE_CONTACTS];
    choose(contactsJson(other, MAINNET.networkPassphrase));
    await heading('Import contacts');
    await screen.findByText('Already saved');
    await click('Add 1 contact');
    await heading('Contacts');
    expect(screen.getByText('Added 1 contact.')).toBeTruthy();
    // From a file there is no way back to that device: nothing offered.
    expect(screen.queryByText(/only on this device/)).toBeNull();
  });

  it('sends 200 contacts as one series of codes that reads back whole', () => {
    const text = contactsText(sampleContacts(200), MAINNET.networkPassphrase);
    const parts = qrTexts(text);
    expect(parts.length).toBeLessThanOrEqual(100);
    expect(readContactsText(text, MAINNET.networkPassphrase)).toMatchObject({ ok: true });
  });
});
