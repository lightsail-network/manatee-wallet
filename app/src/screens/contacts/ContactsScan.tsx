import { useState } from 'react';
import { useNavigate } from 'react-router';
import { BackLink, Bed, Dive, Screen, Title } from '../../design/components';
import { useMessages } from '../../i18n';
import { ScanBox, useAutoScan, useScanner } from '../../device/scanner';
import { readContactsText } from '../../lib/contacts';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useOnce } from '../../app/useOnce';
import { useDevState } from '../../app/devState';
import { readProblem } from './ContactParts';
import { useNetworkPassphrase } from './useContacts';

/** Import by QR code: the camera, until the other device's code (or all its parts) is read. */
export function ContactsScan() {
  const m = useMessages();
  const scanner = useScanner();
  const navigate = useNavigate();
  const dev = useDevState();
  const passphrase = useNetworkPassphrase();
  const [problem, setProblem] = useState('');
  usePage(m.contacts.scanTitle, problem ? 'problem' : '');

  async function scan(auto = false) {
    const text = await scanner.scan('contacts', { auto });
    if (!text) return;
    const read = readContactsText(text, passphrase);
    if (!read.ok) return setProblem(readProblem(m, read));
    // Development: ?state=added goes on to add them.
    const next = dev === 'added' ? `${PATHS.contactsImport}?state=add` : PATHS.contactsImport;
    navigate(next, { replace: true, state: { incoming: read.contacts, scanned: true } });
  }

  // Development: ?state=review|added reads the other device's code at once (the mock camera).
  useOnce(() => {
    if (dev === 'review' || dev === 'added') void scan();
  });
  // Scanning is this page's main action: the camera comes up on entry, not after a code that was not one.
  useAutoScan(!problem && dev === null, () => void scan(true));

  return (
    <Screen group="settings" className="contacts-page">
      <Dive>
        <BackLink to={PATHS.contacts} label={m.contacts.title} />
      </Dive>
      <Bed>
        <section>
          <Title>{m.contacts.scanTitle}</Title>
          <p className="lead">{m.contacts.scanLead}</p>
          <ScanBox purpose="contacts" hint={m.scan.title} onStart={() => void scan()} />
          {problem && (
            <p className="error" role="alert">
              {problem}
            </p>
          )}
        </section>
      </Bed>
    </Screen>
  );
}
