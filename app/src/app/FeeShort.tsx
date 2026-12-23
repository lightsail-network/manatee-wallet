import { Link, useLocation } from 'react-router';
import { FeeLow } from '../design/components';
import { useMessages } from '../i18n';
import type { ActionCost } from '../wallet/types';
import { PATHS, type TopUpState } from './paths';

/**
 * A passkey action the fee account cannot pay for: what the fee balance has,
 * and the top-up first, which leads back here. `onReview`: a review, which
 * shows the fee in a row of its own and can be cancelled.
 */
export function FeeShort({ cost, onReview = false }: { cost?: ActionCost | null; onReview?: boolean }) {
  const m = useMessages();
  const { pathname, search } = useLocation();
  return (
    <div>
      {/* The fee alone may be covered: what is short then is what the transaction locks besides. */}
      <FeeLow fee={cost && cost.fee > cost.feeBalance ? cost.fee : null} has={cost?.feeBalance ?? 0n} inRow={onReview} />
      <div className="stack">
        <Link className="btn" to={PATHS.topUp} state={{ from: pathname + search, need: cost ? { fee: cost.fee, locks: cost.locks } : null } satisfies TopUpState}>
          {m.home.topUp}
        </Link>
      </div>
      {onReview && (
        <Link className="link cancel" to={PATHS.home}>
          {m.common.cancel}
        </Link>
      )}
    </div>
  );
}
