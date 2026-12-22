import { Link, Navigate } from 'react-router';
import { Brand, NetworkProblem, Screen, Sea, Shore } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { formatXlm } from '../../lib/amount';
import { NATIVE } from '../../lib/assets';
import { BackHome, NotConfirmed, Receipt, Result } from './Result';
import { useSwapFlow } from './swapFlow';
import { useSubmission } from './useSubmission';

/** Swapping, then swapped, or one of the ways it can fail. */
export function SwapStatus() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const flow = useSwapFlow();
  const { ticket, state, missing, retry } = useSubmission('swap', flow);
  const phase = (state.status === 'failed' && state.reason) || state.status;
  const titles = {
    loading: m.swap.swapping,
    waiting: m.swap.swapping,
    confirmed: m.swap.swapped,
    'no-answer': m.status.notConfirmed,
    'price-moved': m.swap.notSwapped,
    'earlier-swap': m.swap.notSwapped,
    expired: m.swap.notSwapped,
    failed: m.swap.notSwapped,
    unavailable: m.swap.swapping,
  };
  usePage(titles[phase], phase);

  // What it was: from the ticket, or from the review when nothing was sent.
  const swap = ticket
    ? { from: { id: ticket.from.id ?? NATIVE, code: ticket.from.code }, to: { id: ticket.to.id ?? NATIVE, code: ticket.to.code }, amountIn: BigInt(ticket.amountIn) }
    : flow.review && { from: flow.review.from, to: flow.review.to, amountIn: flow.review.offer.amountIn };
  if (missing || (!swap && phase !== 'loading')) return <Navigate to={PATHS.swap} replace />;

  const received = state.status === 'confirmed' ? state.received : undefined;
  const what = swap ? m.swap.what(m.common.amountOf(fmt(swap.amountIn), swap.from.code), received === undefined ? swap.to.code : m.common.amountOf(fmt(received), swap.to.code)) : '';
  // Starting over: the form with the same assets and amount, also after a reload, and a new quote.
  const startOver = () => {
    if (swap) flow.setDraft({ from: swap.from.id, to: swap.to.id, amount: formatXlm(swap.amountIn, { group: '' }) });
  };
  const notSwapped = {
    'price-moved': m.swap.movedTooFar,
    'earlier-swap': m.swap.earlierSwap,
    expired: m.swap.expired,
    failed: m.common.refused,
  };

  return (
    <Screen group="wallet">
      <Shore>
        <Brand />
      </Shore>
      <Sea>
        <div aria-live="polite">
          {phase === 'unavailable' && <NetworkProblem onRetry={retry} />}

          {phase === 'waiting' && <Result mark="wait" title={m.swap.swapping} what={what} />}

          {state.status === 'confirmed' && (
            <Result mark="done" title={m.swap.swapped} what={what}>
              <Receipt outcome={state} />
              <div className="stack">
                <BackHome />
              </div>
            </Result>
          )}

          {(phase === 'price-moved' || phase === 'earlier-swap' || phase === 'expired' || phase === 'failed') && (
            <Result mark="bad" title={m.swap.notSwapped} what={what} lead={notSwapped[phase]}>
              <div className="stack">
                {/* The earlier swap went through: another one would be a second. */}
                {phase !== 'earlier-swap' && (
                  <Link className="btn" to={PATHS.swap} onClick={startOver}>
                    {m.common.tryAgain}
                  </Link>
                )}
                <BackHome quiet={phase !== 'earlier-swap'} />
              </div>
            </Result>
          )}

          {phase === 'no-answer' && <NotConfirmed what={what} lead={m.swap.noAnswer} onRetry={retry} />}
        </div>
      </Sea>
    </Screen>
  );
}
