import { NetworkProblem } from '../design/components';
import { useFormatXlm, useMessages } from '../i18n';
import type { PreparationProblem as Problem } from '../wallet/types';

/**
 * Why a passkey action could not be prepared: the network could not be
 * reached (its usual notice, with the way to another RPC server), or it was
 * refused: with the network fee over the limit, the wallet unavailable on
 * this network, or the same action signed a moment ago and not sent; else
 * just refused, which a Try again may or may not change.
 */
export function PreparationProblem({ refused, problem, onRetry }: { refused: boolean; problem?: Problem | null; onRetry: () => void }) {
  const m = useMessages();
  const fmt = useFormatXlm();
  if (!refused) return <NetworkProblem onRetry={onRetry} />;
  const text =
    problem?.kind === 'fee-too-high'
      ? m.common.feeTooHigh(fmt(problem.fee, { maxDecimals: 2 }), fmt(problem.limit, { minDecimals: 0 }))
      : problem?.kind === 'shared-code-archived'
        ? m.common.walletUnavailable
        : problem?.kind === 'signed-not-sent'
          ? m.common.signedNotSent
          : m.common.refused;
  return (
    <div>
      <p className="error" role="alert">
        {text}
      </p>
      {problem?.kind !== 'shared-code-archived' && (
        <div className="stack">
          <button className="btn ghost" type="button" onClick={onRetry}>
            {m.common.tryAgain}
          </button>
        </div>
      )}
    </div>
  );
}
