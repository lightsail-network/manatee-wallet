import { buildCommit } from '../../../app/build';
import { TERMS_URL } from '../../../app/paths';
import { OutIcon, Sheet } from '../../../design/components';
import { useMessages } from '../../../i18n';

const build = buildCommit();

/** What this copy of the wallet is, to read out when something is wrong, and its terms. */
export function AboutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const m = useMessages();
  return (
    <Sheet open={open} onClose={onClose} labelledBy="about-title">
      <h2 id="about-title">{m.settings.about}</h2>
      <dl className="kv">
        <dt>{m.settings.build}</dt>
        <dd>{build ?? m.settings.localBuild}</dd>
      </dl>
      <a className="more" href={TERMS_URL} target="_blank" rel="noopener noreferrer">
        {m.common.termsOfUse}
        <OutIcon />
      </a>
      <div className="stack">
        <button className="btn" type="button" onClick={onClose}>
          {m.settings.ok}
        </button>
      </div>
    </Sheet>
  );
}
