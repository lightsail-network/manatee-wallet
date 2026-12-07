import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { checkDestination, checkMemoId, normalizeAddress, shortAddress, withMemoId, type DestinationCheck } from '../../lib/address';
import { formatXlm, parseXlm, type AmountParse } from '../../lib/amount';
import { readText } from '../../lib/clipboard';
import { BackLink, cx, NetworkProblem, PasteIcon, ScanIcon, Screen, Sea, Shore, SmallTick, Title } from '../../design/components';
import { useFormatXlm, useMessages, type Messages } from '../../i18n';
import { useSession, useWalletService } from '../../wallet/context';
import { useScanner } from '../../device/scanner';
import type { SendDraft, SendFieldError } from '../../wallet/types';
import { isNetworkUnavailable } from '../../wallet/errors';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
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
  // A send that may still land: no new one until it is settled.
  const pendingSend = usePendingSend();
  usePage(m.send.title);

  // Coming back from the review or a failed send: the same values, checked.
  const back = flow.draft;
  const [to, setTo] = useState(back?.to ?? '');
  const [memoOpen, setMemoOpen] = useState(back?.memoId !== undefined);
  const [memo, setMemo] = useState(back?.memoId ?? '');
  const [amount, setAmount] = useState(back?.amount ?? '');
  const [showAll, setShowAll] = useState(back !== null);
  const [toTouched, setToTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prepareError, setPrepareError] = useState('');

  const toRef = useRef<HTMLTextAreaElement>(null);
  const memoRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const memoOpenRef = useRef<HTMLButtonElement>(null);

  // The address field grows with what is pasted into it.
  useLayoutEffect(() => {
    const el = toRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [to]);

  const available = balances?.wallet ?? null;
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

  const toMessage = destinationMessage(m, addr, showAll || toTouched || normalizeAddress(to).length >= 8);
  const memoError = memoCheck && !memoCheck.ok && (showAll || memo) ? m.send.errors.memo[memoCheck.reason] : null;
  const amountError =
    (showAll || amount) && (!amountCheck.ok || overBalance) ? amountMessage(m, amountCheck, fmt(available ?? 0n)) : null;
  const combined = addr.ok && memoCheck?.ok ? withMemoId(addr.address, memoCheck.value) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setShowAll(true);
    setToTouched(true);
    if (!addr.ok) return toRef.current?.focus();
    if (memoCheck && !memoCheck.ok) return memoRef.current?.focus();
    if (!amountCheck.ok || overBalance) return amountRef.current?.focus();
    const draft: SendDraft = { to: addr.address, amount, ...(memoAllowed && memoOpen ? { memoId: memo.trim() } : {}) };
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
    if (!prepared.ok) return setPrepareError(sendErrorMessage(m, prepared.errors[0], fmt));
    flow.setDraft(draft);
    flow.setReview(prepared.review);
    flow.setResult(null);
    navigate(PATHS.review);
  }

  return (
    <Screen group="wallet">
      <Shore>
        <BackLink to={PATHS.home} label={m.common.home} />
      </Shore>
      <Sea>
        <Title className="form-title">{m.send.title}</Title>

        {pendingSend ? (
          <PendingSendNotice ticket={pendingSend} />
        ) : read.state === 'unavailable' ? (
          <NetworkProblem onRetry={retry} />
        ) : (
        <form noValidate onSubmit={(e) => void submit(e)}>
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
                onClick={() => {
                  void scanner.scan('address').then((text) => {
                    if (text) setTo(normalizeAddress(text));
                  });
                }}
              >
                <ScanIcon />
                {m.send.scan}
              </button>
            </div>
            <div id="to-msg" aria-live="polite">
              {toMessage && <FieldMessage kind={toMessage.kind}>{toMessage.text}</FieldMessage>}
            </div>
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
              <span className="unit">{m.common.xlm}</span>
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
              <span>{available === null ? '' : m.common.amountXlm(fmt(available))}</span>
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
    </Screen>
  );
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
function sendErrorMessage(m: Messages, error: SendFieldError | undefined, fmt: (s: bigint) => string): string {
  if (!error) return m.common.networkProblem;
  if (error.field === 'memo') return m.send.errors.memo[error.reason];
  if (error.field === 'amount') return error.reason === 'over-balance' ? m.send.errors.amount['over-balance'](fmt(error.available)) : amountMessage(m, { ok: false, reason: error.reason }, '');
  if (error.reason === 'too-short' || error.reason === 'too-long') return m.send.errors.to[error.reason](error.length, error.expected);
  if (error.reason === 'empty') return m.send.errors.to['bad-characters'];
  return m.send.errors.to[error.reason];
}

function amountMessage(m: Messages, check: AmountParse, available: string): string {
  const errors = m.send.errors.amount;
  if (check.ok) return errors['over-balance'](available);
  if (check.reason === 'too-large') return errors['too-large'](available);
  return errors[check.reason];
}
