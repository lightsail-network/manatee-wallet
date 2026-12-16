import type { CSSProperties } from 'react';
import { cx } from '../../design/components';
import { useMessages, type Messages } from '../../i18n';
import { shortAddress } from '../../lib/address';
import { fallbackColour } from '../../lib/assets';
import { networkConfig, type NetworkId } from '../../config/networks';
import type { Contact, ContactsRead } from '../../lib/contacts';

/** A contact's mark: the name's first letter in a circle, as an asset without an icon. Decorative: the name is always written beside it. */
export function ContactMark({ name, size }: { name: string; size?: 'small' | 'tiny' }) {
  return (
    <span className={cx('contact-mark', size)} aria-hidden="true" style={{ '--c': fallbackColour(name) } as CSSProperties}>
      {[...name][0]?.toUpperCase()}
    </span>
  );
}

/** The name over the short address, and the memo when there is one: the same in every list. */
export function ContactText({ contact }: { contact: Contact }) {
  const m = useMessages();
  return (
    <span className="contact-text">
      <b>{contact.name}</b>
      <span>
        {shortAddress(contact.address)}
        {contact.memo && ` · ${m.contacts.memo(contact.memo)}`}
      </span>
    </span>
  );
}

/** Why a file or code was not taken: not a list of contacts, or a list for another network, named when the wallet knows it. */
export function readProblem(m: Messages, read: Extract<ContactsRead, { ok: false }>): string {
  if (read.reason === 'not-contacts') return m.contacts.notContacts;
  const known = (['mainnet', 'testnet', 'local'] as const satisfies readonly NetworkId[]).find((id) => networkConfig(id).networkPassphrase === read.network);
  return known ? m.contacts.otherNetwork(m.common.networks[known]) : m.contacts.unknownNetwork;
}
