import { useEffect, useRef, useState } from 'react';
import { FeeShort } from '../../app/FeeShort';
import { Link, Navigate, useNavigate } from 'react-router';
import { Address, BackLink, Coin, PasskeyPanel, Screen, Sea, Shore, Title } from '../../design/components';
import { useFormatXlm, useMessages, type Messages } from '../../i18n';
import { useWalletService } from '../../wallet/context';
import type { SendCheck, SendReview as Review } from '../../wallet/types';
import { isNetworkUnavailable } from '../../wallet/errors';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { usePrepared } from '../../app/usePrepared';
import { PreparationProblem } from '../../app/PreparationProblem';
import { useSendFlow } from './sendFlow';

/** What will happen, then one passkey confirmation. */
export function SendReview() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const service = useWalletService();
  const flow = useSendFlow();
  const navigate = useNavigate();
  const dev = useDevState();
  const [phase, setPhase] = useState<'review' | 'waiting' | 'unavailable'>('review');
  const [check, setCheck] = useState<SendCheck | 'unavailable' | null>(null);
  const [attempt, setAttempt] = useState(0);
  usePage(m.review.title, phase === 'waiting' ? 'waiting' : 'review');
  const review = flow.review;

  // Tried out while the review shows: a send that would fail never asks for
  // the passkey, and one that would go through is prepared before the tap.
  useEffect(() => {
    if (!review) return;
    let live = true;
    setCheck(null);
    service.checkSend(review).then(
      (result) => live && setCheck(result),
      (error: unknown) => {
        if (!isNetworkUnavailable(error)) throw error;
        if (live) setCheck('unavailable');
      },
    );
    return () => {
      live = false;
    };
  }, [review, service, attempt]);
  const checked = check !== null && check !== 'unavailable' ? check : null;
  const prepared = usePrepared(review && checked?.ok ? { kind: 'send', review } : null);
  // Nothing at a C or W address: the person says, knowing it, that the XLM may go there.
  const noContract = checked?.ok === true && checked.noContract === true;
  const [lossAccepted, setLossAccepted] = useState(false);
  const ready = checked !== null && (!checked.ok || prepared.ready) && (!noContract || lossAccepted);
  const unavailable = phase === 'unavailable' || check === 'unavailable' || prepared.state === 'unavailable';

  // The tap's handler starts the passkey prompt before anything else.
  function confirm(r: Review) {
    if (!ready || checked === null) return;
    if (!checked.ok && checked.reason === 'cannot-receive') return;
    if (!checked.ok) {
      flow.setResult({ kind: 'new-account-minimum' });
      return void navigate(PATHS.status, { replace: true });
    }
    const signing = service.confirmSend(r);
    setPhase('waiting');
    void signing.then((signed) => {
      if (!signed.ok) return setPhase(signed.reason === 'network' ? 'unavailable' : 'review');
      flow.setResult({ kind: 'ticket', ticket: signed.value });
      // The review gives way to the status: Back cannot reach a confirm button for what was just sent.
      navigate(PATHS.status, { replace: true });
    });
  }

  function retry() {
    setPhase('review');
    if (check === 'unavailable') setAttempt((n) => n + 1);
    else prepared.retry();
  }

  // Development: ?state=waiting confirms as soon as the send is prepared.
  const devStarted = useRef(false);
  useEffect(() => {
    if (dev === 'waiting' && review && ready && !devStarted.current) {
      devStarted.current = true;
      confirm(review);
    }
  });

  if (!review) return <Navigate to={PATHS.send} replace />;

  return (
    <Screen group="wallet">
      <Shore>
        <BackLink to={PATHS.send} />
      </Shore>
      <Sea>
        <Title>{m.review.title}</Title>
        <p className="review-amount">
          {fmt(review.amount)}
          <small>{review.asset.code}</small>
        </p>
        <p className="review-asset">
          <Coin asset={review.asset} size="small" />
          <span>
            {review.asset.code} <span className="dom">· {review.asset.domain}</span>
          </span>
        </p>

        <section className="to" aria-labelledby="to-h">
          <h2 id="to-h">{m.review.to}</h2>
          <p className="kind">{kindLabel(m, review)}</p>
          <Address value={review.to} ends />
        </section>

        <dl className="kv">
          {review.memoId !== null && (
            <>
              <dt>{m.review.memoId}</dt>
              <dd>{review.memoId}</dd>
            </>
          )}
          <dt>{m.review.networkFee}</dt>
          <dd>{m.review.about(fmt(review.feeEstimate))}</dd>
          <dt>{m.review.walletAfter}</dt>
          <dd>{m.common.amountOf(fmt(review.walletAfter), review.asset.code)}</dd>
        </dl>

        {noContract ? (
          <div className="notice warn">
            <p>{m.review.noContract(review.asset.code)}</p>
            <label className="check-line">
              <input type="checkbox" checked={lossAccepted} onChange={(e) => setLossAccepted(e.target.checked)} /> {m.review.sendAnyway}
            </label>
          </div>
        ) : (
          (review.type === 'C' || review.type === 'W') && <p className="notice warn">{m.review.smartNote(review.asset.code)}</p>
        )}
        {(review.type === 'M' || (review.type === 'G' && review.memoId !== null)) && <p className="notice">{m.review.exchangeNote}</p>}

        {checked?.ok === false && checked.reason === 'cannot-receive' ? (
          // Nothing is signed: the account cannot hold this asset (no trustline, or not authorised).
          <div>
            <p className="error" role="alert">
              {m.send.cannotReceive(review.asset.code, review.asset.domain)}
            </p>
            <Link className="link cancel" to={PATHS.send}>
              {m.common.back}
            </Link>
          </div>
        ) : prepared.state === 'fee-short' ? (
          <FeeShort />
        ) : unavailable || prepared.state === 'refused' ? (
          <PreparationProblem problem={prepared.problem} refused={!unavailable} onRetry={retry} />
        ) : phase === 'waiting' ? (
          <PasskeyPanel />
        ) : (
          <div>
            <div className="stack">
              <button
                className="btn"
                type="button"
                aria-busy={!ready || undefined}
                aria-disabled={!ready || undefined}
                onClick={() => confirm(review)}
              >
                {m.passkey.confirmButton}
              </button>
            </div>
            <Link className="link cancel" to={PATHS.home}>
              {m.common.cancel}
            </Link>
          </div>
        )}
      </Sea>
    </Screen>
  );
}

function kindLabel(m: Messages, review: Review): string {
  if (review.type === 'C') return review.memoId !== null ? m.review.kindContractMemo : m.review.kindContract;
  if (review.type === 'M') return m.review.kindMuxed;
  if (review.type === 'W') return m.review.kindMuxedContract;
  return review.memoId !== null ? m.review.kindExchangeMemo : m.review.kindAccount;
}
