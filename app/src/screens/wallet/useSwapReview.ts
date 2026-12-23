import { minimumReceived } from '@manatee/chain';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { Stroops } from '../../lib/amount';
import type { SwapMargin } from '../../lib/swapMargin';
import { pathKey } from '../../wallet/common';
import { useWalletService } from '../../wallet/context';
import type { ActionCost, PreparationProblem, SwapOffer, SwapOrder } from '../../wallet/types';
import { PATHS, type ReviewState } from '../../app/paths';
import { useDevConfirm } from '../../app/useDevConfirm';
import { useDevState } from '../../app/devState';
import { usePrepared } from '../../app/usePrepared';
import { useRead } from '../../app/useRead';
import { useTiming } from '../../app/timing';
import { useSwapFlow, type SwapFlowResult, type SwapReviewed } from './swapFlow';

/**
 * The one thing the review asks for, or says:
 * - `cannot-swap`: there is no way between the two assets now;
 * - `waiting`: the passkey is asked for;
 * - `fee-short`: the fee account cannot pay for it;
 * - `unavailable`: the network could not be reached;
 * - `not-prepared`: refused for a reason that is not the swap's own;
 * - `price-moved`: the new price is to be taken first;
 * - `far-below-market`: the price is to be agreed to first;
 * - `too-late`: the passkey took longer than what it signs is valid; it can be confirmed again;
 * - `confirm`: to be confirmed.
 */
export type SwapReviewStatus = 'cannot-swap' | 'waiting' | 'fee-short' | 'unavailable' | 'not-prepared' | 'price-moved' | 'far-below-market' | 'too-late' | 'confirm';

export interface SwapReviewing {
  /** On screen. */
  offer: SwapOffer;
  /** What is signed: for the minimum on screen, by the latest path. */
  order: SwapOrder;
  margin: SwapMargin;
  /** How far below the market price the offer is, as a fraction; null when it cannot be told. */
  impact: number | null;
  status: SwapReviewStatus;
  /** It can be confirmed now. */
  ready: boolean;
  /** The network fee: the quote's until the swap is prepared; null when neither is known. */
  fee: Stroops | null;
  /** What it costs as it was last prepared. */
  cost: ActionCost | null;
  /** With `not-prepared`: why, when known. */
  problem: PreparationProblem | null;
  confirm(): void;
  chooseMargin(margin: SwapMargin): void;
  takeNewPrice(): void;
  /** To a price far below the market's, for as long as this review is open. */
  agree(): void;
  retry(): void;
}

/**
 * The review of a swap. The quote is asked again while it shows. What is
 * signed is always for the minimum on screen: a new quote under it stops the
 * confirmation until the person takes the new price; any other only gives the
 * path to sign. From `askedFrom` below the market price it is agreed to first.
 */
export function useSwapReview({ from, to, offer: first }: SwapReviewed, askedFrom: number): SwapReviewing {
  const service = useWalletService();
  const flow = useSwapFlow();
  const navigate = useNavigate();
  const dev = useDevState();
  const { pollMs } = useTiming();
  const readAgain = (useLocation().state as ReviewState | null)?.readAgain ?? false;
  /** Where the confirmation stands. `refused` is for good. */
  const [phase, setPhase] = useState<'review' | 'waiting' | 'too-late' | 'unavailable' | 'refused'>('review');
  const [offer, setOffer] = useState(first);
  const [path, setPath] = useState(first.path);
  /** The offer on screen is a new price, not taken yet. */
  const [moved, setMoved] = useState(false);
  const [margin, setMargin] = useState(() => service.swapMargin());
  // Development: ?state=anyway.
  const [agreed, setAgreed] = useState(dev === 'anyway');
  const latest = useRead(() => service.quoteSwap({ from: from.id, to: to.id, amountIn: first.amountIn }), [service], {
    initial: { ok: true, offer: first },
    // From the top-up page: it is minutes old.
    initialIsFresh: !readAgain,
    refreshMs: pollMs * 2,
    // A new quote is of no use while the passkey signs what is there, nor once nothing can be signed.
    paused: phase === 'waiting' || phase === 'refused',
  });

  const minOut = minimumReceived(offer.amountOut, margin);
  const order: SwapOrder = { from: from.id, to: to.id, amountIn: offer.amountIn, minOut, path };
  const prepared = usePrepared(phase === 'refused' ? null : { kind: 'swap', order });
  // Known once prepared, and kept while it is prepared again by another path.
  const [cost, setCost] = useState<ActionCost | null>(null);
  if (prepared.cost && prepared.cost !== cost) setCost(prepared.cost);
  const impact = usePriceImpact(offer);
  const farBelow = !agreed && impact.value !== null && impact.known && impact.value >= askedFrom;
  const ready = prepared.ready && impact.known && !farBelow;

  /** The review gives way to the status: Back cannot reach a confirm button for what was just swapped. */
  function end(result: SwapFlowResult) {
    flow.setResult(result);
    navigate(PATHS.swapStatus, { replace: true });
  }

  // What its preparation found. Not while the passkey is asked for: how that ends says it too.
  const problem = prepared.problem?.kind;
  const found = phase === 'waiting' ? undefined : problem;
  const takeNext = useRef(false);
  useEffect(() => {
    if (found === 'price-moved') {
      // Not at this minimum any more: the next quote is the new price, whatever it is.
      takeNext.current = true;
      latest.retry();
    } else if (found === 'cannot-swap') {
      // Said once, and not prepared again with another path.
      setPhase('refused');
    } else if (found === 'earlier-swap') {
      // The swap signed before went through after all: this one would be a second.
      service.earlierSwapSeen();
      end({ kind: 'earlier-swap' });
    }
  }, [found]);

  // Not while the passkey is asked for: what it signs stays as it is.
  const fresh = latest.value;
  const seen = useRef(fresh);
  useEffect(() => {
    if (phase === 'waiting' || fresh === seen.current) return;
    seen.current = fresh;
    // One that no longer works is found out by its preparation; if that asked for this quote, there is no other price to take.
    if (!fresh?.ok) return takeNext.current && fresh ? setPhase('refused') : undefined;
    if (takeNext.current || fresh.offer.amountOut < minOut) {
      takeNext.current = false;
      setOffer(fresh.offer);
      setPath(fresh.offer.path);
      setMoved(true);
      return;
    }
    // Prepared again with every quote: what is signed is good for two minutes only.
    if (pathKey(fresh.offer.path) === pathKey(path)) prepared.refresh();
    else setPath(fresh.offer.path);
  }, [fresh, phase, minOut]);

  // The tap's handler starts the passkey prompt before anything else.
  function confirm() {
    if (!ready) return;
    const signing = service.confirmSwap(order);
    setPhase('waiting');
    void signing.then((signed) => {
      if (signed.ok) return end({ kind: 'ticket', ticket: signed.value });
      switch (signed.reason) {
        case 'price-moved':
        case 'earlier-swap':
          return end({ kind: signed.reason });
        case 'cannot-swap':
          return setPhase('refused');
        case 'too-late':
          return setPhase('too-late');
        case 'network':
          return setPhase('unavailable');
        case 'cancelled':
          return setPhase('review');
      }
    });
  }
  useDevConfirm(ready, confirm);

  function status(): SwapReviewStatus {
    if (phase === 'refused') return 'cannot-swap';
    if (phase === 'waiting') return 'waiting';
    if (prepared.state === 'fee-short') return 'fee-short';
    if (phase === 'unavailable' || prepared.state === 'unavailable' || latest.read.state === 'unavailable') return 'unavailable';
    const own = problem === 'price-moved' || problem === 'cannot-swap' || problem === 'earlier-swap';
    if (prepared.state === 'refused' && !own) return 'not-prepared';
    if (moved) return 'price-moved';
    if (farBelow) return 'far-below-market';
    return phase === 'too-late' ? 'too-late' : 'confirm';
  }

  return {
    offer,
    order,
    margin,
    impact: impact.value,
    status: status(),
    ready,
    fee: cost?.fee ?? offer.feeEstimate,
    cost,
    problem: prepared.problem ?? null,
    confirm,
    // The swap is prepared again for another minimum, and new quotes are held to it.
    chooseMargin: (next) => {
      if (next === margin) return;
      takeNext.current = false;
      service.setSwapMargin(next);
      setMargin(next);
    },
    takeNewPrice: () => {
      setMoved(false);
      if (prepared.state === 'refused') prepared.retry();
    },
    agree: () => setAgreed(true),
    retry: () => {
      setPhase((now) => (now === 'unavailable' ? 'review' : now));
      if (latest.read.state === 'unavailable') latest.retry();
      prepared.retry();
    },
  };
}

/** The offer's price impact, and whether it is known yet: until then the last one shows, and nothing is confirmed. */
function usePriceImpact(offer: SwapOffer): { value: number | null; known: boolean } {
  const service = useWalletService();
  const [impact, setImpact] = useState<{ offer: SwapOffer; value: number | null } | null>(null);
  useEffect(() => {
    let active = true;
    void service.getPriceImpact(offer).then((value) => active && setImpact({ offer, value }));
    return () => {
      active = false;
    };
  }, [offer, service]);
  return { value: impact?.value ?? null, known: impact?.offer === offer };
}
