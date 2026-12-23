import { Fragment, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { formatQuote, formatXlm, parseXlm, type AmountParse } from '../../lib/amount';
import { NATIVE, XLM_ASSET, type AssetInfo } from '../../lib/assets';
import { BackLink, Bubbles, ChevronDown, Coin, cx, FlipIcon, NetworkProblem, Screen, Sea, Shore, Title, TurnIcon } from '../../design/components';
import { useFormatQuote, useFormatXlm, useMessages, type Messages } from '../../i18n';
import { useWalletService } from '../../wallet/context';
import type { SwapOffer } from '../../wallet/types';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { amountStyle } from './amountStyle';
import { AssetSheet } from './AssetSheet';
import { PendingNotice, usePendingSubmission } from './PendingSubmission';
import { useSwapFlow } from './swapFlow';
import { useBalances, walletAssets } from './useBalances';
import { useSwapQuote } from './useSwapQuote';

type Side = 'from' | 'to';

/** The swap form: what is paid above the waterline, what it brings now below it. */
export function Swap() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const fmtQuote = useFormatQuote();
  const service = useWalletService();
  const { read, value: balances, retry } = useBalances();
  const flow = useSwapFlow();
  const navigate = useNavigate();
  // A swap that may still land: no new one until it is settled.
  const pendingSwap = usePendingSubmission('swap');
  usePage(m.swap.title);

  const listed = service.listedAssets();
  // Coming back from the review or a failed swap: the same assets and amount, with a new quote.
  const back = flow.draft;
  const [from, setFrom] = useState(back?.from ?? NATIVE);
  const [to, setTo] = useState(back?.to ?? listed.find((a) => a.id !== NATIVE)?.id ?? NATIVE);
  const [amount, setAmount] = useState(back?.amount ?? '');
  const [showAll, setShowAll] = useState(false);
  const [turned, setTurned] = useState(false);
  const [busy, setBusy] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  // Development: ?state=pick-from and ?state=pick-to open the asset sheets, ?state=price-turned turns the price.
  const dev = useDevState();
  const [pick, setPick] = useState<Side | null>(dev === 'pick-from' ? 'from' : dev === 'pick-to' ? 'to' : null);
  /** The asset the price is of, once chosen: it stays when the two change places. Null: the asset paid. */
  const [priced, setPriced] = useState<string | null>(dev === 'price-turned' ? to : null);

  const held = walletAssets(balances);
  const infoOf = (id: string): AssetInfo => listed.find((a) => a.id === id) ?? XLM_ASSET;
  const [paid, received] = [infoOf(from), infoOf(to)];
  const available = balances ? (held.find((a) => a.id === from)?.balance ?? 0n) : null;

  const check = parseXlm(amount);
  const over = check.ok && available !== null && check.stroops > available;
  const quoting = useSwapQuote(check.ok && !over ? { from, to, amountIn: check.stroops } : null);
  const { quote } = quoting;
  const offer = quote?.ok ? quote.offer : null;
  const refusal = quote?.ok === false ? quote.reason : null;
  const cannotSwap = refusal === 'cannot-swap';
  const overBalance = over || refusal === 'over-balance';
  const amountError =
    (showAll || amount) && (!check.ok || overBalance) ? amountMessage(m, check, m.common.amountOf(fmt(available ?? 0n), paid.code), paid.code) : null;
  const unavailable = read.state === 'unavailable' || quoting.unavailable;
  // Not there yet, or there is none: nothing to review.
  const noOffer = quoting.quoting || cannotSwap;

  /** The asset already on the other side: the two change places. */
  function choose(side: Side, id: string) {
    if (side === 'from') {
      if (id === to) setTo(from);
      setFrom(id);
    } else {
      if (id === from) setFrom(to);
      setTo(id);
    }
    // An asset that leaves the pair takes its price with it.
    if (id !== from && id !== to && priced === (side === 'from' ? from : to)) setPriced(null);
    setPick(null);
  }

  /** The other way round: what would have come out goes in. */
  function flip() {
    setFrom(to);
    setTo(from);
    setAmount(offer ? formatQuote(offer.amountOut, { group: '' }) : '');
    setShowAll(false);
    setTurned((t) => !t);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setShowAll(true);
    if (!check.ok || overBalance) return amountRef.current?.focus();
    if (noOffer || busy) return;
    setBusy(true);
    const latest = await quoting.fresh().finally(() => setBusy(false));
    if (!latest?.ok) return;
    flow.setDraft({ from, to, amount });
    flow.setReview({ from: paid, to: received, offer: latest.offer });
    flow.setResult(null);
    navigate(PATHS.swapReview);
  }

  const receives = offer ? fmtQuote(offer.amountOut) : null;
  const sheetAssets = pick === 'to' ? [...held, ...listed.filter((a) => !held.some((h) => h.id === a.id))] : held;

  return (
    <Screen group="wallet">
      <Shore>
        <BackLink to={PATHS.home} label={m.common.home} />
      </Shore>
      <Sea>
        <Title className="form-title">{m.swap.title}</Title>

        {pendingSwap ? (
          <PendingNotice ticket={pendingSwap} />
        ) : (
          <form noValidate onSubmit={(e) => void submit(e)}>
            <div className={cx('swap', amountError !== null && 'invalid')}>
              <div className="side pay">
                <label htmlFor="pay" id="pay-label">
                  {m.swap.pay}
                </label>
                <div className="line">
                  <span className="num">
                    <input
                      ref={amountRef}
                      id="pay"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0.00"
                      aria-describedby="swap-msg"
                      aria-invalid={amountError !== null || undefined}
                      value={amount}
                      style={amountStyle(amount, 4)}
                      onChange={(e) => setAmount(e.target.value)}
                    />
                  </span>
                  <AssetPill asset={paid} labelledBy="pay-label" onClick={() => setPick('from')} />
                </div>
                <p className="foot-line">
                  <span>
                    {m.send.available} {available === null ? '' : fmt(available)}
                  </span>
                  <button
                    className="link"
                    type="button"
                    onClick={() => {
                      if (available !== null) setAmount(formatXlm(available, { group: '' }));
                    }}
                  >
                    {m.send.max}
                  </button>
                </p>
              </div>
              <button className={cx('flip', turned && 'turned')} type="button" aria-label={m.swap.flip} onClick={flip}>
                <FlipIcon />
              </button>
              <div className="side get">
                <span className="label" id="get-label">
                  {m.swap.receive}
                </span>
                <div className="line">
                  <span className="num" aria-live="polite" aria-busy={quoting.quoting || undefined}>
                    {quoting.quoting ? (
                      <Bubbles />
                    ) : receives !== null ? (
                      <output style={amountStyle(receives, 4)}>{receives}</output>
                    ) : (
                      <output className="none" aria-hidden="true">
                        {cannotSwap ? '–' : fmt(0n)}
                      </output>
                    )}
                  </span>
                  <AssetPill asset={received} labelledBy="get-label" onClick={() => setPick('to')} />
                </div>
                <p className="foot-line" aria-live="polite">
                  {offer && <Price offer={offer} paid={paid} received={received} turned={priced === to} onTurn={() => setPriced(priced === to ? from : to)} />}
                </p>
              </div>
            </div>
            <div className="under-swap" id="swap-msg" aria-live="polite">
              {amountError !== null ? (
                <p className="error">{amountError}</p>
              ) : (
                cannotSwap && <p className="error">{m.swap.cannotSwap(paid.code, received.code)}</p>
              )}
            </div>
            {unavailable ? (
              <NetworkProblem
                onRetry={() => {
                  if (read.state === 'unavailable') retry();
                  if (quoting.unavailable) quoting.retry();
                }}
              />
            ) : (
              <div className="stack tight">
                <button className="btn" type="submit" aria-busy={quoting.quoting || busy || undefined} aria-disabled={noOffer || busy || undefined}>
                  {m.send.review}
                </button>
              </div>
            )}
          </form>
        )}
      </Sea>

      <AssetSheet
        open={pick !== null}
        onClose={() => setPick(null)}
        title={pick === 'to' ? m.swap.receive : m.swap.pay}
        assets={sheetAssets}
        current={pick === 'to' ? to : from}
        onPick={(id) => pick && choose(pick, id)}
      />
    </Screen>
  );
}

/** The asset of one side: opens the sheet to choose another. Named by its side and its code. */
function AssetPill({ asset, labelledBy, onClick }: { asset: AssetInfo; labelledBy: string; onClick: () => void }): ReactNode {
  const id = useId();
  return (
    <button className="which" id={id} type="button" aria-haspopup="dialog" aria-labelledby={`${labelledBy} ${id}`} onClick={onClick}>
      <Coin asset={asset} size="small" />
      {asset.code}
      <ChevronDown />
    </button>
  );
}

/** Enough for one of a cheap asset in a dear one, which is less than the dear one's smallest amount. */
const RATE_DECIMALS = 14;

/** What one of an asset is worth, with RATE_DECIMALS decimals, when `amount` of it goes for `worth` of the other. */
function rateOf(amount: bigint, worth: bigint): bigint {
  return (worth * 10n ** BigInt(RATE_DECIMALS)) / amount;
}

interface PriceProps {
  offer: SwapOffer;
  paid: AssetInfo;
  received: AssetInfo;
  /** What one of the asset received is worth, instead of one of the asset paid. */
  turned: boolean;
  onTurn: () => void;
}

/** The price: a tap turns it round. */
function Price({ offer, paid, received, turned, onTurn }: PriceProps): ReactNode {
  const m = useMessages();
  const fmtQuote = useFormatQuote();
  // Each tap draws the words and the arrows anew, which plays their movement; a new quote does not.
  const [taps, setTaps] = useState(0);
  const [one, other, rate] = turned
    ? [received, paid, rateOf(offer.amountOut, offer.amountIn)]
    : [paid, received, rateOf(offer.amountIn, offer.amountOut)];
  return (
    <button
      className={cx('rate', taps > 0 && 'tapped')}
      type="button"
      onClick={() => {
        setTaps(taps + 1);
        onTurn();
      }}
    >
      <Fragment key={taps}>
        <span className="says">{m.swap.rate(one.code, fmtQuote(rate, RATE_DECIMALS), other.code)}</span>
        <span className="turn">
          <TurnIcon />
        </span>
      </Fragment>{' '}
      <span className="vh">{m.swap.turnRate}</span>
    </button>
  );
}

function amountMessage(m: Messages, check: AmountParse, available: string, code: string): string {
  if (check.ok || check.reason === 'too-large') return m.swap.overBalance(available);
  if (check.reason === 'empty') return m.swap.empty(code);
  if (check.reason === 'too-many-decimals') return m.send.errors.amount[check.reason](code);
  return m.send.errors.amount[check.reason];
}
