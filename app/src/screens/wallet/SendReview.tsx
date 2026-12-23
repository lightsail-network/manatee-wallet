import { useEffect, useState } from 'react';
import { FeeShort } from '../../app/FeeShort';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { Address, BackLink, Coin, PasskeyPanel, Screen, Sea, Shore, Title } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import { exchangeDeposit } from '../../lib/exchanges';
import { useWalletService } from '../../wallet/context';
import type { SendCheck, SendReview as Review } from '../../wallet/types';
import { isNetworkUnavailable } from '../../wallet/errors';
import { PATHS, type ReviewState } from '../../app/paths';
import { useNetworkId } from '../../app/network';
import { usePage } from '../../app/usePage';
import { useDevConfirm } from '../../app/useDevConfirm';
import { usePrepared } from '../../app/usePrepared';
import { PreparationProblem } from '../../app/PreparationProblem';
import { matchContact } from '../../lib/contacts';
import { ContactMark } from '../contacts/ContactParts';
import { useContacts } from '../contacts/useContacts';
import { ExchangeTag } from './ExchangeTag';
import { useSendFlow } from './sendFlow';

/** What will happen, then one passkey confirmation. */
export function SendReview() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const service = useWalletService();
  const network = useNetworkId();
  const flow = useSendFlow();
  const navigate = useNavigate();
  const [phase, setPhase] = useState<'review' | 'waiting' | 'unavailable'>('review');
  const [check, setCheck] = useState<SendCheck | 'unavailable' | null>(null);
  const [attempt, setAttempt] = useState(0);
  usePage(m.review.title, phase === 'waiting' ? 'waiting' : 'review');
  const review = flow.review;
  // From the top-up page: the wallet may have less XLM than when this review was worked out. It is worked out again first.
  const [stale, setStale] = useState((useLocation().state as ReviewState | null)?.readAgain ?? false);
  const contacts = useContacts().list;

  // Tried out while the review shows: a send that would fail never asks for
  // the passkey, and one that would go through is prepared before the tap.
  useEffect(() => {
    if (!review) return;
    let live = true;
    setCheck(null);
    const read = async () => {
      if (!stale) {
        const result = await service.checkSend(review);
        if (live) setCheck(result);
        return;
      }
      const again = flow.draft && (await service.prepareSend(flow.draft));
      if (!live) return;
      // No longer possible, as when it was for everything the wallet had: back to the form, which says why when it is tried.
      if (!again?.ok) return navigate(PATHS.send, { replace: true });
      setStale(false);
      flow.setReview(again.review);
    };
    read().catch((error: unknown) => {
      if (!isNetworkUnavailable(error)) throw error;
      if (live) setCheck('unavailable');
    });
    return () => {
      live = false;
    };
  }, [review, service, attempt, stale]);
  const checked = check !== null && check !== 'unavailable' ? check : null;
  const prepared = usePrepared(review && checked?.ok ? { kind: 'send', review } : null);
  const ready = checked !== null && (!checked.ok || prepared.ready);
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

  useDevConfirm(review !== null && ready, () => review && confirm(review));

  if (!review) return <Navigate to={PATHS.send} replace />;
  const exchange = exchangeDeposit(network, review.to);
  // The saved name goes above the address, never in its place.
  const saved = contacts ? matchContact(contacts, { address: review.to, relay: !!review.relay, memo: review.relay?.memo ?? '' }) : null;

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
          <div className="field-heading">
            <h2 id="to-h">{m.review.to}</h2>
            {exchange && <ExchangeTag name={exchange.name} />}
          </div>
          {saved && (
            <p className="saved-name">
              <ContactMark name={saved.name} size="small" />
              {saved.name}
            </p>
          )}
          <Address value={review.to} />
        </section>

        <dl className="kv">
          {review.relay?.memo && (
            <>
              <dt>{m.send.memo}</dt>
              <dd className="memo">{review.relay.memo}</dd>
            </>
          )}
          {prepared.cost && (
            <>
              <dt>{m.review.networkFee}</dt>
              <dd>{m.review.about(fmt(prepared.cost.fee))}</dd>
            </>
          )}
          <dt>{m.review.walletAfter}</dt>
          <dd>{m.common.amountOf(fmt(review.walletAfter), review.asset.code)}</dd>
        </dl>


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
          <FeeShort cost={prepared.cost} onReview />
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
