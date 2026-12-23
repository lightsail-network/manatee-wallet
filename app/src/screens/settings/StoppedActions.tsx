import { Link } from 'react-router';
import { useMessages } from '../../i18n';
import { FeeShort } from '../../app/FeeShort';
import { PATHS } from '../../app/paths';
import { PreparationProblem } from '../../app/PreparationProblem';
import type { Preparation } from '../../app/usePrepared';

/**
 * Under a stopped operation: "Try again", or what holds it back. A step to
 * sign again that cannot be prepared shows the network problem (with its own
 * Try again) or the top-up; an operation refused for good says so and goes
 * back to settings instead of offering a Try again that cannot work.
 */
export function StoppedActions({ retry, gone, onTryAgain }: { retry: Preparation; gone: boolean; onTryAgain: () => void }) {
  const m = useMessages();
  if (gone) {
    return (
      <div>
        <p className="notice warn" role="alert">
          {m.common.cannotFinish}
        </p>
        <div className="stack">
          <Link className="btn" to={PATHS.settings}>
            {m.common.backToSettings}
          </Link>
        </div>
      </div>
    );
  }
  if (retry.state === 'unavailable' || retry.state === 'refused') return <PreparationProblem problem={retry.problem} refused={retry.state === 'refused'} onRetry={retry.retry} />;
  if (retry.state === 'fee-short') return <FeeShort cost={retry.cost} />;
  return (
    <div className="stack">
      <button className="btn" type="button" aria-busy={!retry.ready || undefined} aria-disabled={!retry.ready || undefined} onClick={() => retry.ready && onTryAgain()}>
        {m.common.tryAgain}
      </button>
    </div>
  );
}
