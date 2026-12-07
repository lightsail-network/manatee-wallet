import { Sheet } from '../../../design/components';
import { useMessages } from '../../../i18n';
import type { PasskeyInfo } from '../../../wallet/types';

/** A passkey cannot remove itself: the account always keeps the key that signed. */
export function SelfSheet({ passkey, other, onClose }: { passkey: PasskeyInfo | null; other: PasskeyInfo | null; onClose: () => void }) {
  const m = useMessages();
  return (
    <Sheet open={passkey !== null} onClose={onClose} labelledBy="self-title">
      {passkey && (
        <>
          <h2 id="self-title">{m.settings.selfTitle(passkey.name)}</h2>
          <p className="lead">{m.settings.selfLead}</p>
          {other && <p className="lead">{m.settings.selfOther(other.name)}</p>}
          <div className="stack">
            <button className="btn" type="button" onClick={onClose}>
              {m.settings.ok}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}
