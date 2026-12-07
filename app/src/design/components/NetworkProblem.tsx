import { Link } from 'react-router';
import { useMessages } from '../../i18n';
import { PATHS } from '../../app/paths';

/**
 * Shown in place of a screen's content when the network cannot be reached:
 * Try again, and the way to another RPC server, signed in or not.
 */
export function NetworkProblem({ onRetry }: { onRetry: () => void }) {
  const m = useMessages();
  return (
    <div className="network-problem">
      <p className="lead" role="alert" tabIndex={-1} data-page-title="">
        {m.common.networkProblem}
      </p>
      <div className="stack">
        <button className="btn" type="button" onClick={onRetry}>
          {m.common.tryAgain}
        </button>
        <Link className="link" to={PATHS.network}>
          {m.common.otherRpc}
        </Link>
      </div>
    </div>
  );
}
