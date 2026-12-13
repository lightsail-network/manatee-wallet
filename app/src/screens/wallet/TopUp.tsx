import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { BackLink, Brand, NetworkProblem, PasskeyPanel, ResultMark, Screen, Sea, Shore, Title } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import { useWalletService } from '../../wallet/context';
import type { SubmissionTicket, TopUpQuote } from '../../wallet/types';
import { isNetworkUnavailable } from '../../wallet/errors';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { useOnce } from '../../app/useOnce';
import { PreparationProblem } from '../../app/PreparationProblem';
import { usePrepared } from '../../app/usePrepared';
import { useBalances } from './useBalances';

type Phase =
  | { kind: 'review' }
  | { kind: 'waiting' }
  | { kind: 'moving'; ticket: SubmissionTicket }
  | { kind: 'done' }
  | { kind: 'no-answer'; ticket: SubmissionTicket }
  | { kind: 'expired' }
  | { kind: 'failed' }
  | { kind: 'unavailable' };

/** Brings the fee balance back to its target with one passkey confirmation. */
export function TopUp() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const service = useWalletService();
  const dev = useDevState();
  const [quote, setQuote] = useState<TopUpQuote | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'review' });
  const titles = {
    review: m.topUp.title,
    waiting: m.topUp.title,
    moving: m.topUp.moving,
    done: m.topUp.done,
    'no-answer': m.status.notConfirmed,
    expired: m.status.notSent,
    failed: m.status.notSent,
    unavailable: m.topUp.title,
  };
  usePage(titles[phase.kind], phase.kind);

  async function load() {
    setPhase({ kind: 'review' });
    try {
      // After a reload, a top-up already submitted is followed, not quoted again.
      const stored = await service.getPendingSubmission();
      if (stored?.kind === 'top-up') return follow(stored, false);
      const q = await service.getTopUpQuote();
      setQuote(q);
      if (dev === 'waiting') devWaiting.current = true;
    } catch (error) {
      if (!isNetworkUnavailable(error)) throw error;
      setPhase({ kind: 'unavailable' });
    }
  }

  useOnce(() => void load());

  async function follow(ticket: SubmissionTicket, again: boolean) {
    setPhase({ kind: 'moving', ticket });
    const outcome = again ? await service.resubmit(ticket) : await service.waitForSubmission(ticket);
    if (outcome.status === 'confirmed') setPhase({ kind: 'done' });
    else if (outcome.status === 'no-answer') setPhase({ kind: 'no-answer', ticket });
    else setPhase({ kind: outcome.status });
  }

  // Prepared while the quote shows; the tap starts the passkey prompt at once.
  const prepared = usePrepared(quote && quote.move > 0n && phase.kind === 'review' ? { kind: 'top-up', quote } : null);
  // Nothing to move: the fee balance is where a top-up would bring it.
  const full = quote !== null && quote.move === 0n && quote.sendToFeeAccount === null;

  // Development: ?state=waiting confirms as soon as the top-up is prepared.
  const devWaiting = useRef(false);
  useEffect(() => {
    if (devWaiting.current && quote && prepared.ready) {
      devWaiting.current = false;
      confirm(quote);
    }
  });

  function confirm(q: TopUpQuote) {
    if (!prepared.ready) return;
    const signing = service.confirmTopUp(q);
    setPhase({ kind: 'waiting' });
    void signing.then((signed) => {
      if (!signed.ok) return setPhase({ kind: signed.reason === 'network' ? 'unavailable' : 'review' });
      return follow(signed.value, false);
    });
  }

  const reviewing = phase.kind === 'review' || phase.kind === 'waiting';
  return (
    <Screen group="wallet">
      <Shore>{reviewing ? <BackLink to={PATHS.home} label={m.common.home} /> : <Brand />}</Shore>
      <Sea>
        {reviewing && quote && full && (
          <div>
            <Title>{m.topUp.title}</Title>
            <p className="lead">{m.topUp.full}</p>
            <dl className="kv">
              <dt>{m.topUp.feeBalance}</dt>
              <dd>{m.common.amountXlm(fmt(quote.feeNow))}</dd>
            </dl>
            <div className="stack">
              <Link className="btn" to={PATHS.home}>
                {m.common.backToHome}
              </Link>
            </div>
          </div>
        )}

        {reviewing && quote && !full && (
          <div>
            <Title>{m.topUp.title}</Title>
            <p className="lead">{m.topUp.lead}</p>
            <div className="topup-move">
              <div className="line">
                <span>{m.topUp.move}</span>
                <b>{m.common.amountXlm(fmt(quote.move))}</b>
              </div>
              <div className="line">
                <span>{m.topUp.feeBalance}</span>
                <b>
                  {m.topUp.now(fmt(quote.feeNow))}
                  <small>{m.topUp.after(fmt(quote.feeAfter))}</small>
                </b>
              </div>
              <div className="line">
                <span>{m.topUp.wallet}</span>
                <b>
                  {m.topUp.now(fmt(quote.walletNow))}
                  <small>{m.topUp.after(fmt(quote.walletAfter))}</small>
                </b>
              </div>
            </div>
          </div>
        )}

        {phase.kind === 'unavailable' && <NetworkProblem onRetry={() => void load()} />}

        {phase.kind === 'review' && (prepared.state === 'unavailable' || prepared.state === 'refused') && <PreparationProblem problem={prepared.problem} refused={prepared.state === 'refused'} onRetry={prepared.retry} />}

        {phase.kind === 'review' && quote?.sendToFeeAccount != null && (
          <div>
            <p className="notice warn">
              <b>{m.home.emptyTitle}</b>
              {m.home.emptyLine(fmt(quote.sendToFeeAccount))}
            </p>
            <div className="stack">
              <Link className="btn" to={PATHS.feeAccount}>
                {m.home.showFeeAccount}
              </Link>
            </div>
          </div>
        )}

        {phase.kind === 'review' && quote && !full && quote.sendToFeeAccount == null && prepared.state !== 'unavailable' && prepared.state !== 'refused' && (
          <div>
            <div className="stack">
              <button className="btn" type="button" aria-busy={!prepared.ready || undefined} aria-disabled={!prepared.ready || undefined} onClick={() => confirm(quote)}>
                {m.passkey.confirmButton}
              </button>
            </div>
            <Link className="link cancel" to={PATHS.feeAccount}>
              {m.topUp.about}
            </Link>
          </div>
        )}

        {phase.kind === 'waiting' && <PasskeyPanel />}

        {phase.kind === 'moving' && (
          <section className="result" aria-live="polite">
            <ResultMark kind="wait" />
            <Title>{m.topUp.moving}</Title>
            <p className="what">{m.topUp.movingWhat(fmt(phase.ticket.kind === 'top-up' ? BigInt(phase.ticket.amount) : 0n))}</p>
          </section>
        )}

        {phase.kind === 'done' && (
          <section className="result" aria-live="polite">
            <ResultMark kind="done" />
            <Title>{m.topUp.done}</Title>
            <TopUpBalances />
            <div className="stack">
              <Link className="btn" to={PATHS.home}>
                {m.common.backToHome}
              </Link>
            </div>
          </section>
        )}

        {(phase.kind === 'no-answer' || phase.kind === 'expired' || phase.kind === 'failed') && (
          <section className="result" aria-live="polite">
            <ResultMark kind="bad" />
            <Title>{phase.kind === 'no-answer' ? m.status.notConfirmed : m.status.notSent}</Title>
            <p className="lead">{phase.kind === 'expired' ? m.status.expired : phase.kind === 'failed' ? m.common.refused : m.status.noAnswer}</p>
            <div className="stack">
              {phase.kind === 'no-answer' && (
                <button className="btn" type="button" onClick={() => void follow(phase.ticket, true)}>
                  {m.common.tryAgain}
                </button>
              )}
              <Link className="btn ghost" to={PATHS.home}>
                {m.common.backToHome}
              </Link>
            </div>
          </section>
        )}
      </Sea>
    </Screen>
  );
}

function TopUpBalances() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const { read, value: balances } = useBalances();
  if (read.state === 'unavailable') return null;
  return (
    <dl className="kv" aria-busy={balances === null || undefined}>
      <dt>{m.topUp.feeBalance}</dt>
      <dd>{balances ? m.common.amountXlm(fmt(balances.fee)) : '-'}</dd>
      <dt>{m.topUp.wallet}</dt>
      <dd>{balances ? m.common.amountXlm(fmt(balances.wallet)) : '-'}</dd>
    </dl>
  );
}
