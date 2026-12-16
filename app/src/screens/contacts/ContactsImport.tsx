import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { BackLink, Bed, Dive, Screen, Title } from '../../design/components';
import { useMessages } from '../../i18n';
import { addContacts, isContact, MAX_CONTACTS, planImport, type Contact } from '../../lib/contacts';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { ContactMark, ContactText } from './ContactParts';
import type { ImportResult } from './Contacts';
import { useContacts } from './useContacts';

/**
 * What an import would add, before anything is saved: every new contact
 * ticked, the ones saved here already only counted. Nothing saved changes.
 */
export function ContactsImport() {
  const m = useMessages();
  const navigate = useNavigate();
  const dev = useDevState();
  const incoming = incomingFrom(useLocation().state);
  const { list, save } = useContacts();
  const [left, setLeft] = useState<ReadonlySet<number>>(new Set());
  const [notSaved, setNotSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  usePage(m.contacts.importTitle);

  const plan = incoming && list ? planImport(list, incoming.contacts) : null;
  const chosen = plan ? plan.fresh.filter((_, i) => !left.has(i)).map((f) => f.contact) : [];
  const over = plan ? chosen.length - plan.room : 0;
  // Nothing new: the button only goes back, saying which contacts only this device has.
  const nothingNew = plan?.fresh.length === 0;
  const ready = plan !== null && (nothingNew || (chosen.length > 0 && over <= 0));

  async function add() {
    if (!plan || !list || !incoming || !ready || busy) return;
    const next = addContacts(list, chosen);
    if (!next) return;
    setBusy(true);
    const saved = nothingNew || (await save(next));
    setBusy(false);
    if (!saved) return setNotSaved(true);
    const result: ImportResult = { added: nothingNew ? 0 : chosen.length, onlyHere: incoming.scanned ? plan.onlyHere : [] };
    navigate(PATHS.contacts, { replace: true, state: result });
  }

  // Development: ?state=add adds them as they come.
  const devAdded = useRef(false);
  useEffect(() => {
    if (dev === 'add' && plan && !devAdded.current) {
      devAdded.current = true;
      void add();
    }
  });

  if (!incoming) return <Navigate to={PATHS.contacts} replace />;

  return (
    <Screen group="settings" className="contacts-page">
      <Dive>
        <BackLink to={PATHS.contacts} label={m.contacts.title} />
      </Dive>
      <Bed>
        <section>
          <Title>{m.contacts.importTitle}</Title>
          {plan && (
            <>
              <dl className="kv">
                <dt>{m.contacts.fresh}</dt>
                <dd>{plan.fresh.length}</dd>
                <dt>{m.contacts.already}</dt>
                <dd>{plan.already}</dd>
              </dl>
              <p className="error over" role="alert">
                {over > 0 ? m.contacts.overLimit(MAX_CONTACTS, over) : ''}
              </p>
              {plan.fresh.length > 0 && (
                <ul className="contact-list incoming">
                  {plan.fresh.map(({ contact, clash }, i) => (
                    <li key={`${contact.address} ${contact.memo}`}>
                      <label>
                        <ContactMark name={contact.name} />
                        <ContactText contact={contact} />
                        <input
                          type="checkbox"
                          checked={!left.has(i)}
                          aria-describedby={clash ? `clash-${i}` : undefined}
                          onChange={() => {
                            const next = new Set(left);
                            if (next.has(i)) next.delete(i);
                            else next.add(i);
                            setLeft(next);
                          }}
                        />
                      </label>
                      {clash && (
                        <p className="clash" id={`clash-${i}`}>
                          {m.contacts.nameUsed}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {notSaved && (
                <p className="error" role="alert">
                  {m.contacts.notSaved}
                </p>
              )}
              <div className="stack">
                <button className="btn" type="button" disabled={!ready} aria-busy={busy || undefined} onClick={() => void add()}>
                  {nothingNew ? m.contacts.done : m.contacts.addCount(chosen.length)}
                </button>
                <Link className="link" to={PATHS.contacts} replace>
                  {m.common.cancel}
                </Link>
              </div>
            </>
          )}
        </section>
      </Bed>
    </Screen>
  );
}

/** The contacts a file or a scan passed in the navigation's state, already checked as section 16 asks. */
function incomingFrom(state: unknown): { contacts: Contact[]; scanned: boolean } | null {
  if (typeof state !== 'object' || state === null || !('incoming' in state)) return null;
  const { incoming } = state;
  const scanned = 'scanned' in state && state.scanned === true;
  return Array.isArray(incoming) && incoming.length <= MAX_CONTACTS && incoming.every(isContact) ? { contacts: incoming, scanned } : null;
}
