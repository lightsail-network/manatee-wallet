import { minimumReceived } from '@manatee/chain';
import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { ArrowDownIcon, BackLink, Coin, PasskeyPanel, Screen, Sea, Sheet, Shore, Title } from '../../design/components';
import { useFormatQuote, useFormatXlm, useMessages } from '../../i18n';
import type { AssetInfo } from '../../lib/assets';
import { SWAP_MARGINS } from '../../lib/swapMargin';
import { SWAP_VENUES } from '../../lib/swapVenues';
import { PATHS } from '../../app/paths';
import { FeeShort } from '../../app/FeeShort';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { PreparationProblem } from '../../app/PreparationProblem';
import { amountStyle } from './amountStyle';
import { useSwapFlow, type SwapReviewed } from './swapFlow';
import { useSwapReview, type SwapReviewing } from './useSwapReview';

/** How far below the market price a swap lands: from the first on it is shown, from the second on it takes one more tap. */
const BELOW_MARKET_SHOWN = 0.02;
const BELOW_MARKET_ASKED = 0.1;

/** What will be swapped, then one passkey confirmation. */
export function SwapReview() {
  const { review } = useSwapFlow();
  return review ? <Review reviewed={review} /> : <Navigate to={PATHS.swap} replace />;
}

function Review({ reviewed }: { reviewed: SwapReviewed }) {
  const m = useMessages();
  const fmt = useFormatXlm();
  const fmtQuote = useFormatQuote();
  const { from, to } = reviewed;
  const review = useSwapReview(reviewed, BELOW_MARKET_ASKED);
  const { offer, order, margin, impact, fee } = review;
  const waiting = review.status === 'waiting';
  usePage(m.swap.reviewTitle, waiting ? 'waiting' : 'review');
  // Development: ?state=margin opens the choice of the minimum.
  const [choosing, setChoosing] = useState(useDevState() === 'margin');

  return (
    <Screen group="wallet">
      <Shore>
        <BackLink to={PATHS.swap} />
      </Shore>
      <Sea>
        <Title>{m.swap.reviewTitle}</Title>
        <div className="legs">
          <Leg asset={from} amount={fmt(offer.amountIn)} />
          <span className="to-next">
            <ArrowDownIcon />
          </span>
          <Leg asset={to} amount={fmtQuote(offer.amountOut)} />
        </div>

        <dl className="kv">
          <dt>
            <button
              className="link"
              type="button"
              aria-haspopup="dialog"
              aria-disabled={waiting || undefined}
              onClick={() => {
                if (!waiting) setChoosing(true);
              }}
            >
              {m.swap.atLeast}
            </button>
          </dt>
          <dd>{m.common.amountOf(fmtQuote(order.minOut), to.code)}</dd>
          {impact !== null && impact >= BELOW_MARKET_SHOWN && (
            <>
              <dt>{m.swap.belowMarket}</dt>
              <dd>{(impact * 100).toFixed(1).replace('.', m.format.decimal)}%</dd>
            </>
          )}
          <dt>{m.swap.walletFee}</dt>
          <dd>{m.swap.free}</dd>
          {fee !== null && (
            <>
              <dt>{m.review.networkFee}</dt>
              <dd>{m.review.about(fmt(fee))}</dd>
            </>
          )}
          <dt>{m.swap.through}</dt>
          <dd>{SWAP_VENUES[order.path.venue]}</dd>
        </dl>

        <NextStep review={review} from={from} to={to} />
      </Sea>

      <Sheet open={choosing} onClose={() => setChoosing(false)} labelledBy="margin-h">
        <h2 id="margin-h">{m.swap.atLeast}</h2>
        <p className="hint">{m.swap.atLeastHint}</p>
        <ul className="picks">
          {SWAP_MARGINS.map((choice) => (
            <li key={choice}>
              <button
                className="pick margin"
                type="button"
                aria-current={choice === margin || undefined}
                onClick={() => {
                  setChoosing(false);
                  review.chooseMargin(choice);
                }}
              >
                <span className="asset-name">
                  <b>{choice / 100}%</b>
                </span>
                <span className="bal">{m.common.amountOf(fmtQuote(minimumReceived(offer.amountOut, choice)), to.code)}</span>
              </button>
            </li>
          ))}
        </ul>
        <button className="link close" type="button" onClick={() => setChoosing(false)}>
          {m.common.close}
        </button>
      </Sheet>
    </Screen>
  );
}

/** Under the swap: the confirm button, or what comes before it or in its place. */
function NextStep({ review, from, to }: { review: SwapReviewing; from: AssetInfo; to: AssetInfo }) {
  const m = useMessages();
  switch (review.status) {
    case 'cannot-swap':
      return (
        <div>
          <p className="error" role="alert">
            {m.swap.cannotSwap(from.code, to.code)}
          </p>
          <Link className="link cancel" to={PATHS.swap}>
            {m.common.back}
          </Link>
        </div>
      );
    case 'waiting':
      return <PasskeyPanel />;
    case 'fee-short':
      return <FeeShort cost={review.cost} onReview />;
    case 'unavailable':
    case 'not-prepared':
      return <PreparationProblem problem={review.problem} refused={review.status === 'not-prepared'} onRetry={review.retry} />;
    case 'price-moved':
      return <LineAndButton line={m.swap.priceMoved} button={m.swap.useNewPrice} onTap={review.takeNewPrice} />;
    case 'far-below-market':
      return <LineAndButton line={m.swap.lessThanMarket(String(Math.round((review.impact ?? 0) * 100)))} button={m.swap.swapAnyway} onTap={review.agree} />;
    case 'too-late':
      return <LineAndButton line={m.swap.tookTooLong} button={m.passkey.confirmButton} busy={!review.ready} onTap={review.confirm} />;
    case 'confirm':
      // A button of its own: focus does not stay on it from the one tapped before.
      return <LineAndButton key="confirm" button={m.passkey.confirmButton} busy={!review.ready} onTap={review.confirm} />;
  }
}

/** One side of the swap: its coin, amount and code, over the issuer's domain. */
function Leg({ asset, amount }: { asset: AssetInfo; amount: string }) {
  return (
    <div className="leg">
      <Coin asset={asset} size="big" />
      <div className="what">
        <p className="review-amount" style={amountStyle(amount)}>
          {amount}
          <small>{asset.code}</small>
        </p>
        <span className="dom">{asset.domain}</span>
      </div>
    </div>
  );
}

/** The way on, with a line above it when there is something to agree to first, or to know. */
function LineAndButton({ line, button, busy = false, onTap }: { line?: string; button: string; busy?: boolean; onTap: () => void }) {
  const m = useMessages();
  return (
    <div className={line === undefined ? undefined : 'line-and-button'}>
      {line !== undefined && (
        <p className="lead" role="alert">
          {line}
        </p>
      )}
      <div className="stack">
        <button className="btn" type="button" aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={onTap}>
          {button}
        </button>
      </div>
      <Link className="link cancel" to={PATHS.home}>
        {m.common.cancel}
      </Link>
    </div>
  );
}
