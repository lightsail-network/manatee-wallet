import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { checkDestination, normalizeAddress } from '../../lib/address';
import { formatXlm, parseXlm, type AmountParse } from '../../lib/amount';
import { NATIVE, XLM_ASSET, type AssetInfo, type HeldAsset } from '../../lib/assets';
import { readText } from '../../lib/clipboard';
import { exchangeDeposit } from '../../lib/exchanges';
import { byName, matchContact, takesRelay, type Contact } from '../../lib/contacts';
import { AddressBookIcon, AssetName, BackLink, ChevronDown, Coin, cx, NetworkProblem, PasteIcon, ScanIcon, Screen, Sea, Sheet, Shore, Title } from '../../design/components';
import { useFormatXlm, useMessages, type Messages } from '../../i18n';
import { useSession, useWalletService } from '../../wallet/context';
import { ScanBox, useScanner } from '../../device/scanner';
import type { SendDraft, SendFieldError } from '../../wallet/types';
import { isNetworkUnavailable } from '../../wallet/errors';
import { PATHS } from '../../app/paths';
import { useNetworkId } from '../../app/network';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { ExchangeTag } from './ExchangeTag';
import { RelaySwitch } from './RelaySwitch';
import { useBalances } from './useBalances';
import { useSendFlow } from './sendFlow';
import { PendingSendNotice, usePendingSend } from './PendingSend';
import { destinationError, memoMessage } from './fieldMessages';
import { ContactMark, ContactText } from '../contacts/ContactParts';
import { useContacts } from '../contacts/useContacts';

/** The send form. Checks as the person types; the wallet checks again on Review. */
export function Send() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const service = useWalletService();
  const network = useNetworkId();
  const scanner = useScanner();
  const session = useSession();
  const { read, value: balances, retry } = useBalances();
  const flow = useSendFlow();
  const navigate = useNavigate();
  const location = useLocation();
  // A send that may still land: no new one until it is settled.
  const pendingSend = usePendingSend();

  // Coming back from the review or a failed send: the same values, checked.
  const back = flow.draft;
  // The asset: as it was, or the one tapped on home; XLM otherwise.
  const [assetId, setAssetId] = useState<string>(back?.asset ?? assetFromState(location.state) ?? NATIVE);
  const dev = useDevState();
  // Development: ?state=pick opens the asset sheet, ?state=contacts the contacts; ?state=submit taps Review once the balances are in.
  const [pickOpen, setPickOpen] = useState(dev === 'pick');
  const [contactsOpen, setContactsOpen] = useState(dev === 'contacts');
  const contacts = useContacts().list;
  // What the wallet holds: XLM first, then the other assets in order.
  const held: HeldAsset[] = balances ? [{ ...XLM_ASSET, balance: balances.wallet }, ...balances.assets] : [];
  // One no longer held falls back to XLM; before the balances arrive, the listed one names the form.
  const chosen = balances ? (held.find((a) => a.id === assetId) ?? held[0] ?? null) : null;
  const asset: AssetInfo = chosen ?? service.listedAssets().find((a) => a.id === assetId) ?? XLM_ASSET;
  usePage(m.send.title(asset.code));
  const [to, setAddress] = useState(back?.to ?? '');
  // Only a new destination needs a default. Keep the choice when returning from Review.
  const [relayChoice, setRelayChoice] = useState<boolean | null>(back ? !!back.relay : null);
  const [memo, setMemo] = useState(back?.relay?.memo ?? '');
  const memoRef = useRef<HTMLInputElement>(null);
  function setTo(value: string) {
    if (normalizeAddress(value) !== normalizeAddress(to)) {
      setRelayChoice(null);
      setMemo('');
    }
    setAddress(value);
  }
  /** A contact chosen: its address, switch and memo, as saved. */
  function pickContact(contact: Contact) {
    setAddress(contact.address);
    setRelayChoice(takesRelay(contact.address) ? contact.relay : null);
    setMemo(contact.memo);
    setContactsOpen(false);
  }
  const [amount, setAmount] = useState(back?.amount ?? '');
  const [showAll, setShowAll] = useState(back !== null);
  const [toTouched, setToTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prepareError, setPrepareError] = useState('');
  // The destination cannot hold the asset: said under the address until either changes.
  const [refused, setRefused] = useState<{ to: string; asset: string } | null>(null);

  // The camera shows in the form, under the address; a code read fills the address.
  function scan() {
    void scanner.scan('address').then((text) => {
      if (text) setTo(normalizeAddress(text));
    });
  }

  const toRef = useRef<HTMLTextAreaElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // The address field grows with what is pasted into it.
  useLayoutEffect(() => {
    const el = toRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [to]);

  const available = chosen?.balance ?? null;
  const own = { wallet: session.address, feeAccount: session.feeAccount };
  const addr = checkDestination(to, own);
  const canRelay = addr.ok && (addr.type === 'G' || addr.type === 'M');
  const exchange = canRelay ? exchangeDeposit(network, addr.address) : null;
  const memoRequired = exchange?.memoRequired ?? false;
  // A known G deposit must go through Relay. For M deposits it is the default.
  const relay = canRelay && (memoRequired || (relayChoice ?? !!exchange));
  const checkMemoFor = addr.ok && addr.type === 'G' && !exchange && relayChoice === null ? addr.address : null;
  useEffect(() => {
    if (!checkMemoFor) return;
    let active = true;
    // A missing or unreadable declaration leaves the switch off. A manual choice always wins.
    void service.memoRequired(checkMemoFor).catch(() => false).then((required) => {
      if (active) setRelayChoice((choice) => choice ?? required);
    });
    return () => { active = false; };
  }, [service, checkMemoFor]);
  const memoError = relay ? memoMessage(m, memo, memoRequired) : null;
  // The name of a saved address, once the address is complete: never a guess from part of it, and never a memo filled in.
  const saved = contacts ? matchContact(contacts, { address: addr.ok ? addr.address : null, relay, memo }) : null;
  const showMemoError = !!memoError && (showAll || memo !== '');
  const amountCheck = parseXlm(amount);
  const overBalance = amountCheck.ok && available !== null && amountCheck.stroops > available;

  const cannotReceive = refused !== null && addr.ok && refused.to === addr.address && refused.asset === asset.id;
  const toError = cannotReceive ? m.send.cannotReceive(asset.code, asset.domain) : destinationError(m, addr, showAll || toTouched || normalizeAddress(to).length >= 8);
  const amountError =
    (showAll || amount) && (!amountCheck.ok || overBalance) ? amountMessage(m, amountCheck, fmt(available ?? 0n), asset.code) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (checkMemoFor) return;
    setShowAll(true);
    setToTouched(true);
    if (!addr.ok) return toRef.current?.focus();
    if (memoError) return memoRef.current?.focus();
    if (!amountCheck.ok || overBalance) return amountRef.current?.focus();
    const draft: SendDraft = {
      to: addr.address,
      ...(relay ? { relay: { memo } } : {}),
      amount,
      ...(asset.id === NATIVE ? {} : { asset: asset.id }),
    };
    setBusy(true);
    setPrepareError('');
    let prepared: Awaited<ReturnType<typeof service.prepareSend>>;
    try {
      prepared = await service.prepareSend(draft);
    } catch (error) {
      if (!isNetworkUnavailable(error)) throw error;
      return setPrepareError(m.common.networkProblem);
    } finally {
      setBusy(false);
    }
    // Checked again with the latest balance: say what is wrong now.
    if (!prepared.ok) {
      const [first] = prepared.errors;
      if (first?.field === 'to' && first.reason === 'cannot-receive') {
        setRefused({ to: addr.address, asset: asset.id });
        return toRef.current?.focus();
      }
      return setPrepareError(sendErrorMessage(m, first, fmt, asset.code));
    }
    flow.setDraft(draft);
    flow.setReview(prepared.review);
    flow.setResult(null);
    navigate(PATHS.review);
  }

  const devSubmitted = useRef(false);
  useEffect(() => {
    if (dev !== 'submit' || !balances || devSubmitted.current) return;
    devSubmitted.current = true;
    formRef.current?.requestSubmit();
  });

  return (
    <Screen group="wallet">
      <Shore>
        <BackLink to={PATHS.home} label={m.common.home} />
      </Shore>
      <Sea>
        <Title className="form-title">{m.send.title(asset.code)}</Title>

        {pendingSend ? (
          <PendingSendNotice ticket={pendingSend} />
        ) : read.state === 'unavailable' ? (
          <NetworkProblem onRetry={retry} />
        ) : (
        <form ref={formRef} noValidate onSubmit={(e) => void submit(e)}>
          {held.length > 1 && (
            <div className="field">
              <label htmlFor="asset">{m.send.asset}</label>
              <button className="asset-field" id="asset" type="button" aria-haspopup="dialog" onClick={() => setPickOpen(true)}>
                <Coin asset={asset} />
                <AssetName asset={asset} />
                <span className="bal">{available === null ? '' : fmt(available)}</span>
                <ChevronDown />
              </button>
            </div>
          )}

          <div className={cx('field', toError !== null && 'invalid')}>
            {/* As tall as the exchange tag, with or without it and the saved name: nothing below moves when they come and go. */}
            <div className="field-heading to-heading">
              <label htmlFor="to">{m.send.to}</label>
              <span id="to-exchange" aria-live="polite">{exchange && <ExchangeTag name={exchange.name} />}</span>
              <span id="to-contact" className="saved-as" aria-live="polite">
                {saved && (
                  <>
                    <ContactMark name={saved.name} size="tiny" />
                    <span className="saved-name">{saved.name}</span>
                  </>
                )}
              </span>
            </div>
            <textarea
              ref={toRef}
              className="input address"
              id="to"
              rows={2}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="characters"
              placeholder={m.send.toPlaceholder}
              aria-describedby="to-exchange to-contact to-msg"
              aria-invalid={toError !== null || undefined}
              value={to}
              onChange={(e) => setTo(e.target.value)}
              onBlur={() => {
                if (to.trim()) {
                  setTo(normalizeAddress(to));
                  setToTouched(true);
                }
              }}
            />
            <div className="tools">
              <button
                className="chip"
                type="button"
                onClick={() => {
                  void readText().then((text) => {
                    if (text) setTo(normalizeAddress(text));
                  });
                }}
              >
                <PasteIcon />
                {m.send.paste}
              </button>
              <button
                className="chip"
                type="button"
                onClick={scan}
              >
                <ScanIcon />
                {m.send.scan}
              </button>
              <button className="chip" type="button" aria-haspopup="dialog" onClick={() => setContactsOpen(true)}>
                <AddressBookIcon />
                {m.contacts.title}
              </button>
            </div>
            <div id="to-msg" aria-live="polite">
              {toError !== null && <p className="error">{toError}</p>}
            </div>
            <ScanBox purpose="address" hint={m.scan.title} onStart={scan} whileScanning />
          </div>

          {canRelay && (
            <RelaySwitch
              label={exchange ? m.send.exchangeRelay : m.send.relay}
              details={!exchange ? m.send.relayInfo : memoRequired ? m.send.exchangeRelayInfo : m.send.muxedRelayInfo}
              checked={relay}
              locked={memoRequired}
              onPress={() => setRelayChoice(!relay)}
            />
          )}
          {relay && (
            <div className={cx('field', showMemoError && 'invalid')}>
              <div className="field-heading">
                <label htmlFor="memo">{m.send.memo}</label>
                {memoRequired && <span className="required">{m.send.required}</span>}
              </div>
              <input ref={memoRef} className="input" id="memo" required={memoRequired} autoComplete="off" autoCapitalize="none" spellCheck={false}
                placeholder={exchange?.memoRequired ? m.send.depositMemo(exchange.name) : m.send.memoPlaceholder}
                value={memo} onChange={(e) => setMemo(e.target.value)}
                aria-describedby="memo-msg" aria-invalid={showMemoError || undefined} />
              <p id="memo-msg" className="error form-msg" aria-live="polite">{showMemoError && memoError}</p>
            </div>
          )}

          <div className={cx('field', amountError && 'invalid')}>
            <label htmlFor="amount">{m.send.amount}</label>
            <div className="amount-box">
              <input
                ref={amountRef}
                id="amount"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                aria-describedby="amount-msg avail"
                aria-invalid={amountError ? true : undefined}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
              <span className="unit">{asset.code}</span>
              <button
                className="chip"
                type="button"
                onClick={() => {
                  if (available !== null) setAmount(formatXlm(available, { group: '' }));
                }}
              >
                {m.send.max}
              </button>
            </div>
            <div id="amount-msg" aria-live="polite">
              {amountError && <p className="error">{amountError}</p>}
            </div>
            <p className="hint avail" id="avail">
              <span>{m.send.available}</span>
              <span>{available === null ? '' : m.common.amountOf(fmt(available), asset.code)}</span>
            </p>
          </div>

          {prepareError && (
            <p className="error" role="alert">
              {prepareError}
            </p>
          )}
          <div className="stack">
            <button className="btn" type="submit" aria-busy={busy || !!checkMemoFor || undefined} aria-disabled={!!checkMemoFor || undefined} disabled={busy}>
              {m.send.review}
            </button>
          </div>
        </form>
        )}
      </Sea>

      <Sheet open={pickOpen} onClose={() => setPickOpen(false)} labelledBy="pick-h" className="tall">
        <h2 id="pick-h">{m.send.asset}</h2>
        <ul className="picks">
          {held.map((a) => (
            <li key={a.id}>
              <button
                className="pick"
                type="button"
                aria-current={a.id === asset.id || undefined}
                onClick={() => {
                  setAssetId(a.id);
                  setPickOpen(false);
                }}
              >
                <Coin asset={a} />
                <AssetName asset={a} />
                <span className="bal">{fmt(a.balance)}</span>
              </button>
            </li>
          ))}
        </ul>
        <button className="link close" type="button" onClick={() => setPickOpen(false)}>
          {m.common.close}
        </button>
      </Sheet>

      <Sheet open={contactsOpen} onClose={() => setContactsOpen(false)} labelledBy="contacts-h" className="tall">
        <ContactPicker contacts={contacts ?? []} onPick={pickContact} onClose={() => setContactsOpen(false)} />
      </Sheet>
    </Screen>
  );
}

/** With more contacts than this, a search field joins the list. */
const SEARCH_FROM = 8;

/** The saved addresses: one tap fills the form and closes the sheet. */
function ContactPicker({ contacts, onPick, onClose }: { contacts: readonly Contact[]; onPick: (contact: Contact) => void; onClose: () => void }) {
  const m = useMessages();
  const [search, setSearch] = useState('');
  const words = search.trim().toLowerCase();
  const shown = byName(contacts).filter((c) => !words || c.name.toLowerCase().includes(words) || c.address.toLowerCase().includes(words) || c.memo.toLowerCase().includes(words));
  return (
    <>
      <h2 id="contacts-h">{m.contacts.title}</h2>
      {contacts.length > SEARCH_FROM && (
        <input className="input contact-search" type="search" aria-label={m.contacts.search} placeholder={m.contacts.search} autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
      )}
      {contacts.length === 0 ? (
        <p className="lead">{m.contacts.none}</p>
      ) : (
        <ul className="picks" aria-labelledby="contacts-h">
          {shown.map((contact) => (
            <li key={`${contact.address} ${contact.memo}`}>
              <button className="pick" type="button" onClick={() => onPick(contact)}>
                <ContactMark name={contact.name} />
                <ContactText contact={contact} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <button className="link close" type="button" onClick={onClose}>
        {m.common.close}
      </button>
    </>
  );
}

/** The asset a tap on home chose, passed in the navigation's state. */
function assetFromState(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null || !('asset' in state)) return undefined;
  return typeof state.asset === 'string' ? state.asset : undefined;
}

/** What the service found wrong when it checked the send again. */
function sendErrorMessage(m: Messages, error: SendFieldError | undefined, fmt: (s: bigint) => string, code: string): string {
  if (!error) return m.common.networkProblem;
  if (error.field === 'memo') return error.reason === 'required' ? m.send.errors.memo.required : m.common.refused;
  if (error.field === 'asset') return m.send.notListed;
  if (error.field === 'amount') return error.reason === 'over-balance' ? m.send.errors.amount['over-balance'](fmt(error.available), code) : amountMessage(m, { ok: false, reason: error.reason }, '', code);
  if (error.reason === 'too-short' || error.reason === 'too-long') return m.send.errors.to[error.reason](error.length, error.expected);
  if (error.reason === 'empty') return m.send.errors.to['bad-characters'];
  // Shown under the address instead (see submit); here only for completeness.
  if (error.reason === 'cannot-receive') return m.common.refused;
  return m.send.errors.to[error.reason];
}

function amountMessage(m: Messages, check: AmountParse, available: string, code: string): string {
  const errors = m.send.errors.amount;
  if (check.ok) return errors['over-balance'](available, code);
  if (check.reason === 'too-large') return errors['too-large'](available, code);
  if (check.reason === 'empty' || check.reason === 'too-many-decimals') return errors[check.reason](code);
  return errors[check.reason];
}
