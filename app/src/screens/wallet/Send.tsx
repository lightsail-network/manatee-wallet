import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { checkDestination, checkMemoId, normalizeAddress, shortAddress, withMemoId, type DestinationCheck } from '../../lib/address';
import { formatXlm, parseXlm, type AmountParse } from '../../lib/amount';
import { NATIVE, XLM_ASSET, type AssetInfo, type HeldAsset } from '../../lib/assets';
import { readText } from '../../lib/clipboard';
import { AssetName, BackLink, ChevronDown, Coin, cx, NetworkProblem, PasteIcon, ScanIcon, Screen, Sea, Sheet, Shore, SmallTick, Title } from '../../design/components';
import { useFormatXlm, useMessages, type Messages } from '../../i18n';
import { useSession, useWalletService } from '../../wallet/context';
import { ScanBox, useScanner } from '../../device/scanner';
import type { SendDraft, SendFieldError } from '../../wallet/types';
import { isNetworkUnavailable } from '../../wallet/errors';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { useBalances } from './useBalances';
import { useSendFlow } from './sendFlow';
import { PendingSendNotice, usePendingSend } from './PendingSend';

/** The send form. Checks as the person types; the wallet checks again on Review. */
export function Send() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const service = useWalletService();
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
  // Development: ?state=pick opens the asset sheet; ?state=submit taps Review once the balances are in.
  const [pickOpen, setPickOpen] = useState(dev === 'pick');
  // What the wallet holds: XLM first, then the other assets in order.
  const held: HeldAsset[] = balances ? [{ ...XLM_ASSET, balance: balances.wallet }, ...balances.assets] : [];
  // One no longer held falls back to XLM; before the balances arrive, the listed one names the form.
  const chosen = balances ? (held.find((a) => a.id === assetId) ?? held[0] ?? null) : null;
  const asset: AssetInfo = chosen ?? service.listedAssets().find((a) => a.id === assetId) ?? XLM_ASSET;
  usePage(m.send.title(asset.code));
  const [to, setTo] = useState(back?.to ?? '');
  const [memoOpen, setMemoOpen] = useState(back?.memoId !== undefined);
  const [memo, setMemo] = useState(back?.memoId ?? '');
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
  const memoRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const memoOpenRef = useRef<HTMLButtonElement>(null);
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
  // An M or W address carries its memo ID already.
  const memoAllowed = addr.ok && addr.type !== 'M' && addr.type !== 'W';
  const addressKind = addr.ok ? addr.type : null;
  // An address with its own memo ID: any memo typed before goes, so it can never ride along to the next address.
  useLayoutEffect(() => {
    if (addressKind === 'M' || addressKind === 'W') {
      setMemo('');
      setMemoOpen(false);
    }
  }, [addressKind]);
  const memoCheck = memoAllowed && memoOpen ? checkMemoId(memo) : null;
  const amountCheck = parseXlm(amount);
  const overBalance = amountCheck.ok && available !== null && amountCheck.stroops > available;

  const cannotReceive = refused !== null && addr.ok && refused.to === addr.address && refused.asset === asset.id;
  const toMessage = cannotReceive
    ? { kind: 'error' as const, text: m.send.cannotReceive(asset.code, asset.domain) }
    : destinationMessage(m, addr, showAll || toTouched || normalizeAddress(to).length >= 8);
  const memoError = memoCheck && !memoCheck.ok && (showAll || memo) ? m.send.errors.memo[memoCheck.reason] : null;
  const amountError =
    (showAll || amount) && (!amountCheck.ok || overBalance) ? amountMessage(m, amountCheck, fmt(available ?? 0n), asset.code) : null;
  const combined = addr.ok && memoCheck?.ok ? withMemoId(addr.address, memoCheck.value) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setShowAll(true);
    setToTouched(true);
    if (!addr.ok) return toRef.current?.focus();
    if (memoCheck && !memoCheck.ok) return memoRef.current?.focus();
    if (!amountCheck.ok || overBalance) return amountRef.current?.focus();
    const draft: SendDraft = {
      to: addr.address,
      amount,
      ...(memoAllowed && memoOpen ? { memoId: memo.trim() } : {}),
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

          <div className={cx('field', toMessage?.kind === 'error' && 'invalid')}>
            <label htmlFor="to">{m.send.to}</label>
            <textarea
              ref={toRef}
              className="input address"
              id="to"
              rows={2}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="characters"
              placeholder={m.send.toPlaceholder}
              aria-describedby="to-msg"
              aria-invalid={toMessage?.kind === 'error' || undefined}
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
            </div>
            <div id="to-msg" aria-live="polite">
              {toMessage && <FieldMessage kind={toMessage.kind}>{toMessage.text}</FieldMessage>}
            </div>
            <ScanBox purpose="address" hint={m.scan.title} onStart={scan} whileScanning />
          </div>

          {memoAllowed && !memoOpen && (
            <button
              ref={memoOpenRef}
              className="link memo-open"
              type="button"
              aria-expanded="false"
              aria-controls="memo"
              onClick={() => {
                setMemoOpen(true);
                requestAnimationFrame(() => memoRef.current?.focus());
              }}
            >
              {addr.ok && addr.type === 'C' ? m.send.addMemoContract : m.send.addMemo}
            </button>
          )}

          {memoAllowed && memoOpen && (
            <div className="memo" id="memo">
              <div className={cx('field', memoError && 'invalid')}>
                <div className="head">
                  <label htmlFor="memo-id">{m.send.memoId}</label>
                  <button
                    className="link"
                    type="button"
                    onClick={() => {
                      setMemoOpen(false);
                      setMemo('');
                      requestAnimationFrame(() => memoOpenRef.current?.focus());
                    }}
                  >
                    {m.send.remove}
                  </button>
                </div>
                <input
                  ref={memoRef}
                  className="input"
                  id="memo-id"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder={m.send.memoPlaceholder}
                  aria-describedby="memo-msg"
                  aria-invalid={memoError ? true : undefined}
                  value={memo}
                  onChange={(e) => setMemo(e.target.value)}
                />
                <div id="memo-msg" aria-live="polite">
                  {memoError && <FieldMessage kind="error">{memoError}</FieldMessage>}
                </div>
              </div>
              {combined && <p className="combined">{m.send.combined(<code>{shortAddress(combined)}</code>)}</p>}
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
              {amountError && <FieldMessage kind="error">{amountError}</FieldMessage>}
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
            <button className="btn" type="submit" aria-busy={busy || undefined} disabled={busy}>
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
    </Screen>
  );
}

/** The asset a tap on home chose, passed in the navigation's state. */
function assetFromState(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null || !('asset' in state)) return undefined;
  return typeof state.asset === 'string' ? state.asset : undefined;
}

function FieldMessage({ kind, children }: { kind: 'found' | 'error'; children: ReactNode }) {
  if (kind === 'error') return <p className="error">{children}</p>;
  return (
    <p className="found">
      <SmallTick />
      <span>{children}</span>
    </p>
  );
}

function destinationMessage(m: Messages, check: DestinationCheck, showErrors: boolean): { kind: 'found' | 'error'; text: string } | null {
  if (check.ok) {
    if (check.type === 'G') return { kind: 'found', text: m.send.foundAccount(shortAddress(check.address)) };
    if (check.type === 'M' || check.type === 'W') return { kind: 'found', text: m.send.foundMuxed };
    return { kind: 'found', text: m.send.foundContract(shortAddress(check.address)) };
  }
  if (check.reason === 'empty' || !showErrors) return null;
  const errors = m.send.errors.to;
  if (check.reason === 'too-short' || check.reason === 'too-long') {
    return { kind: 'error', text: errors[check.reason](check.length, check.expected) };
  }
  return { kind: 'error', text: errors[check.reason] };
}

/** What the service found wrong when it checked the send again. */
function sendErrorMessage(m: Messages, error: SendFieldError | undefined, fmt: (s: bigint) => string, code: string): string {
  if (!error) return m.common.networkProblem;
  if (error.field === 'asset') return m.send.notListed;
  if (error.field === 'memo') return m.send.errors.memo[error.reason];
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
