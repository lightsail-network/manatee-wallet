import { buildCommit } from '../../../app/build';
import { Sheet } from '../../../design/components';
import { useMessages } from '../../../i18n';

const build = buildCommit();

/** What this copy of the wallet is, to read out when something is wrong. */
export function AboutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const m = useMessages();
  return (
    <Sheet open={open} onClose={onClose} labelledBy="about-title">
      <h2 id="about-title">{m.settings.about}</h2>
      <dl className="kv">
        <dt>{m.settings.build}</dt>
        <dd>{build ?? m.settings.localBuild}</dd>
      </dl>
      <div className="stack">
        <button className="btn" type="button" onClick={onClose}>
          {m.settings.ok}
        </button>
      </div>
    </Sheet>
  );
}
