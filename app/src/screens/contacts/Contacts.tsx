import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { BackLink, Bed, ChevronRight, Dive, Screen, Sheet, Title } from '../../design/components';
import { useMessages } from '../../i18n';
import { byName, CONTACTS_FILE_NAME, contactsJson, isContact, MAX_CONTACTS, readContactsFile, sameContact, type Contact } from '../../lib/contacts';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { ContactMark, ContactText, readProblem } from './ContactParts';
import { ContactSheet } from './ContactSheet';
import { useContacts, useNetworkPassphrase } from './useContacts';

type Open =
  | { kind: 'add' }
  | { kind: 'edit'; contact: Contact }
  | { kind: 'delete'; contact: Contact }
  | { kind: 'export' }
  | { kind: 'import'; problem: string }
  | null;

/** What an import leaves for this page to say: how many it added, and which contacts only this device has (after a QR code). */
export interface ImportResult {
  added: number;
  onlyHere: Contact[];
}

/** A file larger than this is not a list of contacts: 200 of them come to about 60 KB. */
const MAX_FILE_BYTES = 1_000_000;

/** Settings → Contacts: the saved addresses, adding and editing them, import and export. */
export function Contacts() {
  const m = useMessages();
  const navigate = useNavigate();
  const location = useLocation();
  const dev = useDevState();
  const passphrase = useNetworkPassphrase();
  const { list, save } = useContacts();
  const imported = importResult(location.state);
  const [open, setOpen] = useState<Open>(null);
  const [status, setStatus] = useState(imported && imported.added > 0 ? m.contacts.added(imported.added) : '');
  const fileRef = useRef<HTMLInputElement>(null);
  usePage(m.contacts.title);

  // Development: ?state=add|edit|delete|export|import|bad-file|file-saved opens that sheet or state.
  useEffect(() => {
    if (!list) return;
    const binance = list.find((c) => c.memo !== '') ?? list[0];
    if (dev === 'add') setOpen({ kind: 'add' });
    if (dev === 'edit' && binance) setOpen({ kind: 'edit', contact: binance });
    if (dev === 'delete' && binance) setOpen({ kind: 'delete', contact: binance });
    if (dev === 'export') setOpen({ kind: 'export' });
    if (dev === 'import') setOpen({ kind: 'import', problem: '' });
    if (dev === 'bad-file') setOpen({ kind: 'import', problem: m.contacts.notContacts });
    if (dev === 'file-saved') setStatus(m.contacts.fileSaved(CONTACTS_FILE_NAME));
  }, [list === null, dev]); // once the list is read

  const full = list !== null && list.length >= MAX_CONTACTS;
  const onlyHere = imported && list ? imported.onlyHere.filter((c) => list.some((s) => sameContact(s, c))) : [];
  const close = () => setOpen(null);

  async function chooseFile(file: File) {
    const read = file.size > MAX_FILE_BYTES ? null : readContactsFile(new Uint8Array(await file.arrayBuffer()), passphrase);
    if (!read || !read.ok) return setOpen({ kind: 'import', problem: read ? readProblem(m, read) : m.contacts.notContacts });
    navigate(PATHS.contactsImport, { state: { incoming: read.contacts, scanned: false } });
  }

  return (
    <Screen group="settings" className="contacts-page">
      <Dive>
        <BackLink to={PATHS.settings} label={m.common.settings} />
      </Dive>
      <Bed>
        <section>
          <Title>{m.contacts.title}</Title>
          <p className="hint done" role="status">
            {status}
          </p>
          {onlyHere.length > 0 && (
            <div className="notice">
              <b>{m.contacts.onlyHere(onlyHere.length)}</b>
              <button className="link" type="button" onClick={() => navigate(PATHS.contactsQr, { state: { only: onlyHere } })}>
                {m.contacts.showQr}
              </button>
            </div>
          )}
          {list &&
            (list.length ? (
              <ul className="contact-list">
                {byName(list).map((contact) => (
                  <li key={`${contact.address} ${contact.memo}`}>
                    <ContactMark name={contact.name} />
                    <ContactText contact={contact} />
                    <button className="link" type="button" aria-haspopup="dialog" aria-label={m.contacts.editTitle(contact.name)} onClick={() => setOpen({ kind: 'edit', contact })}>
                      {m.contacts.edit}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="lead">{m.contacts.none}</p>
            ))}
          {list && (
            <>
              <div className="stack">
                <button className="btn ghost" type="button" aria-haspopup="dialog" disabled={full} onClick={() => setOpen({ kind: 'add' })}>
                  {m.contacts.add}
                </button>
              </div>
              {full && <p className="hint limit">{m.contacts.limit(MAX_CONTACTS)}</p>}
              <div className="contact-moves">
                <button className="more" type="button" aria-haspopup="dialog" onClick={() => setOpen({ kind: 'import', problem: '' })}>
                  {m.contacts.import}
                  <ChevronRight />
                </button>
                {list.length > 0 && (
                  <button className="more" type="button" aria-haspopup="dialog" onClick={() => setOpen({ kind: 'export' })}>
                    {m.contacts.export}
                    <ChevronRight />
                  </button>
                )}
              </div>
            </>
          )}
        </section>
      </Bed>

      {list && (
        <>
          <ContactSheet
            open={open?.kind === 'add' || open?.kind === 'edit'}
            title={open?.kind === 'edit' ? m.contacts.editTitle(open.contact.name) : m.contacts.add}
            start={open?.kind === 'edit' ? open.contact : undefined}
            editing={open?.kind === 'edit' ? open.contact : null}
            contacts={list}
            onClose={close}
            onDelete={open?.kind === 'edit' ? () => setOpen({ kind: 'delete', contact: open.contact }) : undefined}
            onSave={async (contact) => {
              const editing = open?.kind === 'edit' ? open.contact : null;
              const saved = await save(editing ? list.map((c) => (c === editing ? contact : c)) : [...list, contact]);
              if (saved) {
                setStatus('');
                close();
              }
              return saved;
            }}
          />

          <Sheet open={open?.kind === 'delete'} onClose={close} labelledBy="delete-h">
            {open?.kind === 'delete' && (
              <>
                <h2 id="delete-h">{m.contacts.deleteTitle(open.contact.name)}</h2>
                <div className="stack">
                  <button
                    className="btn"
                    type="button"
                    onClick={() => {
                      const gone = open.contact;
                      void save(list.filter((c) => c !== gone)).then((saved) => {
                        if (saved) setStatus('');
                        close();
                      });
                    }}
                  >
                    {m.contacts.delete}
                  </button>
                  <button className="btn ghost" type="button" onClick={close}>
                    {m.contacts.keep}
                  </button>
                </div>
              </>
            )}
          </Sheet>

          <Sheet open={open?.kind === 'export'} onClose={close} labelledBy="export-h">
            <h2 id="export-h">{m.contacts.exportTitle(list.length)}</h2>
            <div className="stack">
              <button className="btn" type="button" onClick={() => navigate(PATHS.contactsQr)}>
                {m.contacts.showQr}
              </button>
              <button
                className="btn ghost"
                type="button"
                onClick={() => {
                  download(CONTACTS_FILE_NAME, contactsJson(list, passphrase));
                  setStatus(m.contacts.fileSaved(CONTACTS_FILE_NAME));
                  close();
                }}
              >
                {m.contacts.saveFile}
              </button>
            </div>
            <button className="link close" type="button" onClick={close}>
              {m.common.close}
            </button>
          </Sheet>

          <Sheet open={open?.kind === 'import'} onClose={close} labelledBy="import-h">
            <h2 id="import-h">{m.contacts.importTitle}</h2>
            {open?.kind === 'import' && open.problem && (
              <p className="error" role="alert">
                {open.problem}
              </p>
            )}
            <div className="stack">
              <button className="btn" type="button" onClick={() => navigate(PATHS.contactsScan)}>
                {m.contacts.scanQr}
              </button>
              <button className="btn ghost" type="button" onClick={() => fileRef.current?.click()}>
                {m.contacts.chooseFile}
              </button>
            </div>
            {/* In the sheet: the page behind it is inert while it is open. */}
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              aria-label={m.contacts.chooseFile}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void chooseFile(file);
              }}
            />
            <button className="link close" type="button" onClick={close}>
              {m.common.close}
            </button>
          </Sheet>
        </>
      )}
    </Screen>
  );
}

/** The result an import passed in the navigation's state, if it is one. */
function importResult(state: unknown): ImportResult | null {
  if (typeof state !== 'object' || state === null || !('added' in state) || !('onlyHere' in state)) return null;
  const { added, onlyHere } = state;
  if (typeof added !== 'number' || !Array.isArray(onlyHere) || !onlyHere.every(isContact)) return null;
  return { added, onlyHere };
}

/** Hands the browser a file to save, as a download. */
function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
