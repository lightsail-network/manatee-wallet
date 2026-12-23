import { Link } from 'react-router';
import { ConfirmButton } from '../../design/components';
import { useMessages } from '../../i18n';
import { FeeShort } from '../../app/FeeShort';
import { PATHS } from '../../app/paths';
import { ConfirmationProblem } from '../../app/PreparationProblem';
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
  if (retry.failed) return <ConfirmationProblem prepared={retry} />;
  if (retry.state === 'fee-short') return <FeeShort cost={retry.cost} />;
  return (
    <div className="stack">
      <ConfirmButton busy={!retry.ready} onTap={() => retry.ready && onTryAgain()}>
        {m.common.tryAgain}
      </ConfirmButton>
    </div>
  );
}
