import { buildCommit } from '../../../app/build';
import { useNetworkId } from '../../../app/network';
import { TERMS_URL, VERIFY_BUILD_URL } from '../../../app/paths';
import { OutIcon, Sheet } from '../../../design/components';
import { useMessages } from '../../../i18n';

/** What this copy of the wallet is, to read out when something is wrong, and its terms. */
export function AboutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const m = useMessages();
  const network = useNetworkId();
  const build = buildCommit();
  return (
    <Sheet open={open} onClose={onClose} labelledBy="about-title">
      <h2 id="about-title">{m.settings.about}</h2>
      <dl className="kv">
        <dt>{m.settings.build}</dt>
        <dd>{build ?? m.settings.localBuild}</dd>
      </dl>
      {/* Only the mainnet wallet's releases are signed, so only there is something to check. */}
      {build !== null && network === 'mainnet' && (
        <a className="more" href={VERIFY_BUILD_URL} target="_blank" rel="noopener noreferrer">
          {m.settings.verifyBuild}
          <OutIcon />
        </a>
      )}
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
