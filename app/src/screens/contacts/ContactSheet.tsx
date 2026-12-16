import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { cx, Sheet } from '../../design/components';
import { useMessages } from '../../i18n';
import { checkDestination, normalizeAddress } from '../../lib/address';
import { checkContactName, MAX_NAME, sameContact, takesRelay, type Contact } from '../../lib/contacts';
import { destinationError, memoMessage } from '../wallet/fieldMessages';
import { RelaySwitch } from '../wallet/RelaySwitch';

export interface ContactDraft {
  name: string;
  address: string;
  relay: boolean;
  memo: string;
}

const EMPTY: ContactDraft = { name: '', address: '', relay: false, memo: '' };

/**
 * Adding, editing or saving after a send: a name, the address, and for a G or
 * M address Send's switch with its memo. No exchange tag and no locked switch
 * here: a contact keeps what the person chose.
 */
export function ContactSheet({
  open,
  title,
  start,
  editing,
  contacts,
  onSave,
  onClose,
  onDelete,
}: {
  open: boolean;
  title: string;
  /** What the fields start with: the contact being edited, or the send just made. */
  start?: ContactDraft;
  /** The saved contact being edited; it may keep its own address and memo. */
  editing?: Contact | null;
  contacts: readonly Contact[];
  /** Saves the contact; false when the browser did not keep it. */
  onSave: (contact: Contact) => Promise<boolean>;
  onClose: () => void;
  /** Editing: Delete in place of Cancel. */
  onDelete?: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} labelledBy="contact-h" className="contact-sheet">
      {/* A new form each time the sheet opens. */}
      {open && <ContactForm title={title} start={start ?? EMPTY} editing={editing ?? null} contacts={contacts} onSave={onSave} onClose={onClose} onDelete={onDelete} />}
    </Sheet>
  );
}

function ContactForm({ title, start, editing, contacts, onSave, onClose, onDelete }: {
  title: string;
  start: ContactDraft;
  editing: Contact | null;
  contacts: readonly Contact[];
  onSave: (contact: Contact) => Promise<boolean>;
  onClose: () => void;
  onDelete?: () => void;
}) {
  const m = useMessages();
  const [name, setName] = useState(start.name);
  const [address, setAddress] = useState(start.address);
  const [relayOn, setRelayOn] = useState(start.relay);
  const [memo, setMemo] = useState(start.memo);
  const [tried, setTried] = useState(false);
  const [addressTouched, setAddressTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notSaved, setNotSaved] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const addressRef = useRef<HTMLTextAreaElement>(null);
  const memoRef = useRef<HTMLInputElement>(null);

  // The address field grows with what is pasted into it.
  useLayoutEffect(() => {
    const el = addressRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [address]);

  const named = checkContactName(name);
  const nameError = !tried || named.ok ? null : named.reason === 'empty' ? m.common.nameEmpty : m.contacts.nameTooLong(MAX_NAME);
  const addr = checkDestination(address);
  const addressError = addr.ok
    ? null
    : addr.reason === 'empty'
      ? tried ? m.contacts.addressEmpty : null
      : destinationError(m, addr, tried || addressTouched || normalizeAddress(address).length >= 8);
  const canRelay = addr.ok && takesRelay(addr.address);
  const relay = canRelay && relayOn;
  const memoError = relay ? memoMessage(m, memo, false) : null;
  const showMemoError = !!memoError && (tried || memo !== '');
  const contact: Contact | null = named.ok && addr.ok && !memoError ? { name: named.name, address: addr.address, relay, memo: relay ? memo : '' } : null;
  // The same address and memo saved under another name: one contact each.
  const twin = contact && contacts.find((c) => c !== editing && sameContact(c, contact));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    setNotSaved(false);
    if (!named.ok) return nameRef.current?.focus();
    if (!addr.ok) return addressRef.current?.focus();
    if (memoError) return memoRef.current?.focus();
    if (!contact || twin || busy) return;
    setBusy(true);
    const saved = await onSave(contact);
    setBusy(false);
    if (!saved) setNotSaved(true);
  }

  return (
    <form noValidate onSubmit={(e) => void submit(e)}>
      <h2 id="contact-h">{title}</h2>
      <div className={cx('field', nameError && 'invalid')}>
        <label htmlFor="contact-name">{m.contacts.name}</label>
        <input
          ref={nameRef}
          className="input"
          id="contact-name"
          autoComplete="off"
          aria-describedby="contact-name-msg"
          aria-invalid={nameError ? true : undefined}
          value={name}
          // Control characters cannot be part of a name: they go as they are typed or pasted.
          onChange={(e) => setName(e.target.value.replace(/[\p{Cc}\p{Cs}]/gu, ''))}
        />
        <p id="contact-name-msg" className="error form-msg" aria-live="polite">{nameError}</p>
      </div>
      <div className={cx('field', addressError && 'invalid')}>
        <label htmlFor="contact-address">{m.contacts.address}</label>
        <textarea
          ref={addressRef}
          className="input address"
          id="contact-address"
          rows={2}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="characters"
          placeholder={m.send.toPlaceholder}
          aria-describedby="contact-address-msg"
          aria-invalid={addressError ? true : undefined}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onBlur={() => {
            if (address.trim()) {
              setAddress(normalizeAddress(address));
              setAddressTouched(true);
            }
          }}
        />
        <p id="contact-address-msg" className="error form-msg" aria-live="polite">{addressError ?? (twin ? m.contacts.alreadySaved(twin.name) : null)}</p>
      </div>
      {canRelay && <RelaySwitch label={m.send.relay} details={m.send.relayInfo} checked={relay} onPress={() => setRelayOn(!relay)} />}
      {relay && (
        <div className={cx('field', showMemoError && 'invalid')}>
          <label htmlFor="contact-memo">{m.send.memo}</label>
          <input
            ref={memoRef}
            className="input"
            id="contact-memo"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={m.send.memoPlaceholder}
            aria-describedby="contact-memo-msg"
            aria-invalid={showMemoError || undefined}
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
          />
          <p id="contact-memo-msg" className="error form-msg" aria-live="polite">{showMemoError && memoError}</p>
        </div>
      )}
      {notSaved && (
        <p className="error" role="alert">
          {m.contacts.notSaved}
        </p>
      )}
      <div className="stack">
        <button className="btn" type="submit" aria-busy={busy || undefined}>
          {m.contacts.save}
        </button>
        {onDelete ? (
          <button className="link danger" type="button" aria-haspopup="dialog" onClick={onDelete}>
            {m.contacts.delete}
          </button>
        ) : (
          <button className="link" type="button" onClick={onClose}>
            {m.common.cancel}
          </button>
        )}
      </div>
    </form>
  );
}
