import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useWalletService, useWalletState } from '../../wallet/context';
import { MockWalletService } from '../../wallet/mock/MockWalletService';
import { useSendFlow } from '../wallet/sendFlow';
import { useSwapFlow } from '../wallet/swapFlow';
import { parseXlm } from '../../lib/amount';
import { DEV_GROUPS, devEntryId, findDevEntry, isOwnDocument, type DevEntry } from './entries';
import { PATHS, type TopUpState } from '../../app/paths';
import { LOCALES, useI18n, type Locale } from '../../i18n';
import './dev.css';

/** A full page load to another document is under way. */
let leaving = false;

/**
 * Development only (not in production builds): jump to any screen and
 * state by putting the mock wallet into the right state first. Plain on
 * purpose: not the product.
 */
export default function DevPage() {
  const service = useWalletService();
  const { refresh } = useWalletState();
  const flow = useSendFlow();
  const swapFlow = useSwapFlow();
  const navigate = useNavigate();
  const [fast, setFast] = useState(false);
  const [params] = useSearchParams();
  const goTo = params.get('go');
  const lang = params.get('lang');
  const { setLocale } = useI18n();

  // /dev?go=<id> opens a state directly, for bookmarks and screenshots.
  useEffect(() => {
    // /dev?lang=zhHans switches the language first.
    if (lang && Object.hasOwn(LOCALES, lang)) setLocale(lang as Locale);
    const entry = goTo ? findDevEntry(goTo) : undefined;
    if (entry && service instanceof MockWalletService) void go(entry);
  }, [goTo]); // go() closes over the mock and the router, both stable here

  if (!(service instanceof MockWalletService)) return <p className="devpage">The screen picker works with the mock wallet only.</p>;
  const mock = service;

  async function go(entry: DevEntry) {
    if (isOwnDocument(entry.path)) {
      // Once: StrictMode runs the effect twice, and a second load would abort the first.
      if (!leaving) window.location.assign(entry.path);
      leaving = true;
      return;
    }
    mock.setSpeed(entry.speed ?? (fast ? 0.1 : 1));
    mock.reset(entry.setup);
    mock.passkeyPrompt.autoConfirm(entry.autoConfirm ?? 0);
    flow.clear();
    swapFlow.clear();
    /** A review is opened, now or by going back to it. */
    const opens = (review: string) => (entry.from ?? entry.path).startsWith(review);
    if (entry.send) {
      const asset = entry.send.asset === undefined ? undefined : mock.listedAssets().find((a) => a.code === entry.send?.asset)?.id;
      const relay = entry.send.memo !== undefined ? { memo: entry.send.memo } : undefined;
      const draft = { to: entry.send.to, ...(relay ? { relay } : {}), amount: entry.send.amount, ...(asset ? { asset } : {}) };
      flow.setDraft(draft);
      if (opens(PATHS.review)) {
        const prepared = await mock.prepareSend(draft);
        if (prepared.ok) flow.setReview(prepared.review);
      }
    }
    if (entry.swap) {
      const side = (code: string) => mock.listedAssets().find((a) => a.code === code);
      const [from, to, amount] = [side(entry.swap.from ?? 'XLM'), side(entry.swap.to ?? 'USDC'), parseXlm(entry.swap.amount)];
      if (from && to && amount.ok) {
        swapFlow.setDraft({ from: from.id, to: to.id, amount: entry.swap.amount });
        if (opens(PATHS.swapReview)) {
          const quote = await mock.quoteSwap({ from: from.id, to: to.id, amountIn: amount.stroops });
          if (quote.ok) swapFlow.setReview({ from, to, offer: quote.offer });
        }
      }
    }
    await refresh(() => navigate(entry.path, { state: entry.from === undefined ? null : ({ from: entry.from, need: entry.need === undefined ? null : { fee: entry.need, locks: 0n } } satisfies TopUpState) }));
  }

  return (
    <div className="devpage">
      <h1>Manatee Wallet: screens and states</h1>
      <p>
        Development only. Each link resets the mock wallet to that state and opens the screen. Where the passkey is asked for, tap the panel.
      </p>
      <label className="devfast">
        <input type="checkbox" checked={fast} onChange={(e) => setFast(e.target.checked)} /> Fast waits
      </label>
      {DEV_GROUPS.map((group) => (
        <section key={group.title}>
          <h2>{group.title}</h2>
          <ol>
            {group.screens.map((screen) => (
              <li key={screen.name}>
                <b>{screen.name}</b>
                <ul>
                  {screen.states.map((entry) => (
                    <li key={entry.label}>
                      <button type="button" title={devEntryId(screen.name, entry.label)} onClick={() => void go(entry)}>
                        {entry.label}
                      </button>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
