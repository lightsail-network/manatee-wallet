import { Navigate, useLocation, useNavigate } from 'react-router';
import { BackLink, Bed, Dive, QrCode, Screen, Title } from '../../design/components';
import { useMessages } from '../../i18n';
import { contactsText, isContact, type Contact } from '../../lib/contacts';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useContacts, useNetworkPassphrase } from './useContacts';

/** Export by QR code: every contact, or after an import only those the other device does not have. */
export function ContactsQr() {
  const m = useMessages();
  const navigate = useNavigate();
  const passphrase = useNetworkPassphrase();
  const only = onlyFrom(useLocation().state);
  const { list } = useContacts();
  usePage(m.contacts.qrTitle);
  const contacts = only ?? list;
  if (contacts?.length === 0) return <Navigate to={PATHS.contacts} replace />;
  return (
    <Screen group="settings" className="contacts-page">
      <Dive>
        <BackLink to={PATHS.contacts} label={m.contacts.title} />
      </Dive>
      <Bed>
        <section>
          <Title>{m.contacts.qrTitle}</Title>
          <p className="lead">{only ? m.contacts.qrLeadOnlyHere : m.contacts.qrLead}</p>
          <div className="qr-block">{contacts && <QrCode value={contactsText(contacts, passphrase)} />}</div>
          <div className="stack">
            <button className="btn" type="button" onClick={() => navigate(PATHS.contacts)}>
              {m.contacts.done}
            </button>
          </div>
        </section>
      </Bed>
    </Screen>
  );
}

/** The contacts an import page passed in the navigation's state, if any. */
function onlyFrom(state: unknown): Contact[] | null {
  if (typeof state !== 'object' || state === null || !('only' in state)) return null;
  const { only } = state;
  return Array.isArray(only) && only.every(isContact) ? only : null;
}
