// The authorisation page: one request from the site that opened this window,
// shown, decided, answered. Its screens follow the request:
//
//   waiting → checking → confirm → passkey → returning (closes)
//                                          → sending → done (closes)
//                                                    / failed, not sent, no answer (stay)
//   getAddress: connect, or sign in then connect
//   stops: the reason, and Close; the site hears at once
//
// A transaction the wallet sends is answered once its outcome on the ledger
// is known, the moment it is known; only a success closes by itself.
//
// Leaving for the wallet is always a full page load ("Open my wallet"): this
// page never shows the wallet's own screens.

import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Manatee } from '../design/components/Manatee';
import { PasskeyPanel } from '../design/components/PasskeyPanel';
import { Title } from '../design/components/Title';
import { usePageFocus } from '../design/components/usePageFocus';
import { useFormatXlm, useMessages, type Messages } from '../i18n';
import { shortAddress } from '../lib/address';
import { isNetworkUnavailable } from '../wallet/errors';
import type { CallView } from './describe';
import { type Answer, type ProtocolError, type Request, protocolError, siteName } from './protocol';
import type { ConnectService, Review, Signed, Stop } from './service';
import { stopError } from './stops';
import type { Transport } from './transport';
import { Asker, Brief, CallCard, CallToggle, ChangesCard, GoingBack, InsideCard, KeyIcon, Popup, Result, TokenCard, tokenTitle, useArmed } from './ui';

/** How long a request waits for a decision. */
export const DECISION_MS = 5 * 60_000;
/** A button that decides is live this long after the page shows (a double click that opened the window cannot land on it). */
export const ARM_MS = 600;
/** How long a result shows before the window closes itself. */
const CLOSE_AFTER_MS = 1_500;

type Screen =
  | { name: 'waiting' }
  | { name: 'direct' }
  | { name: 'checking' }
  | { name: 'connect'; address: string; feeAccount: string | null }
  | { name: 'signin' }
  | { name: 'confirm'; review: Review; failed: boolean }
  | { name: 'passkey'; review: Review }
  | { name: 'returning' }
  | { name: 'sending'; review: Review }
  | { name: 'done'; review: Review }
  /** On the ledger, failed: the fee was spent. */
  | { name: 'failed'; review: Review; code: string | null }
  /** Refused when sent, or expired before it landed: nothing happened. */
  | { name: 'not-sent'; review: Review; code: string | null; expired: boolean }
  | { name: 'no-answer'; review: Review }
  /** The network could not be reached: `retry` while nothing was signed. */
  | { name: 'unavailable'; retry: (() => void) | null }
  /** `brief`: the call the stop is about, shown in one line. */
  | { name: 'stop'; stop: Stop; brief: Review | null; open: boolean };

export interface ConnectDev {
  /** Confirms as soon as the button is live (the panel still waits for its tap). */
  autoApprove?: boolean;
  /** Overrides DECISION_MS. */
  decisionMs?: number;
  /** Taps "Use another wallet" once the Connect screen has its wallet. */
  autoAnotherWallet?: boolean;
}

/** Known networks by passphrase, for "The site asked for …". */
function networkName(m: Messages, passphrase: string | null): string {
  if (passphrase === 'Public Global Stellar Network ; September 2015') return m.common.networks.mainnet;
  if (passphrase === 'Test SDF Network ; September 2015') return m.common.networks.testnet;
  return m.connect.anotherNetwork;
}

export function ConnectApp({
  service,
  transport,
  networkName: here,
  goToWallet = () => window.location.assign('/'),
  dev,
}: {
  service: ConnectService;
  transport: Transport;
  /** This wallet's network, as named on screen. */
  networkName: string;
  /** A full page load into the wallet. */
  goToWallet?: () => void;
  dev?: ConnectDev;
}) {
  const m = useMessages();
  const [screen, setScreen] = useState<Screen>({ name: 'waiting' });
  const [origin, setOrigin] = useState<string | null>(null);
  const request = useRef<Request | null>(null);
  /** The answer a screen holds back until the person closes it (a different wallet, an unreachable network). */
  const held = useRef<ProtocolError | null>(null);
  const screenRef = useRef(screen);
  screenRef.current = screen;
  /** When the request stops waiting for a decision (DECISION_MS after it came). */
  const deadline = useRef<number | null>(null);
  /** Counts reads and sign-ins: only the latest may change the screen (a slow read for one wallet never covers another just chosen). */
  const epoch = useRef(0);
  /** A result that came too late: the request was answered, or something newer started. */
  const stale = useCallback((mine: number) => transport.answered || mine !== epoch.current, [transport]);

  const answer = useCallback(
    (a: Answer) => {
      held.current = null;
      transport.respond(a);
    },
    [transport],
  );
  const stop = useCallback(
    (s: Stop, brief: Review | null = null) => {
      // The site hears at once; the window stays for the person to read.
      answer({ error: stopError(s) });
      setScreen({ name: 'stop', stop: s, brief, open: false });
    },
    [answer],
  );
  /**
   * A read or a tap that rejected. The network: its screen, with Try again
   * where nothing was signed (`retry`), the answer held until then; anything
   * else is the wallet's own fault: the site hears `internal-error`.
   */
  const failed = useCallback(
    (error: unknown, retry: (() => void) | null) => {
      if (isNetworkUnavailable(error)) {
        if (retry) {
          held.current = protocolError('rpc-unavailable');
        } else {
          answer({ error: protocolError('rpc-unavailable') });
        }
        setScreen({ name: 'unavailable', retry });
        return;
      }
      stop({ kind: 'invalid', code: -1, reason: 'internal-error', detail: error instanceof Error ? error.message : String(error) });
    },
    [answer, stop],
  );
  const closeSoon = useCallback(() => setTimeout(() => transport.close(), CLOSE_AFTER_MS), [transport]);
  const close = useCallback(() => {
    if (held.current) answer({ error: held.current });
    service.release();
    transport.close();
  }, [answer, service, transport]);

  const prepare = useCallback(
    (r: Extract<Request, { method: 'signTransaction' | 'signAuthEntry' }>, account: string) => {
      setScreen({ name: 'checking' });
      const mine = ++epoch.current;
      const signing = r.method === 'signTransaction' ? ({ kind: 'transaction', xdr: r.xdr, submit: r.opts.submit, account } as const) : ({ kind: 'entry', preimage: r.authEntry, account } as const);
      service.prepare(signing).then(
        (prepared) => {
          if (stale(mine)) return;
          if (prepared.ok) setScreen({ name: 'confirm', review: prepared.review, failed: false });
          else stop(prepared.stop);
        },
        (error: unknown) => {
          if (!stale(mine)) failed(error, () => prepare(r, account));
        },
      );
    },
    [failed, service, stale, stop],
  );

  const readAddress = useCallback(
    (address: string) => {
      setScreen({ name: 'connect', address, feeAccount: null });
      const mine = ++epoch.current;
      service.walletAddress(address).then(
        (w) => {
          if (stale(mine)) return;
          if (w.ok) setScreen({ name: 'connect', address: w.address, feeAccount: w.feeAccount });
          else stop({ kind: 'not-ready' });
        },
        (error: unknown) => {
          if (!stale(mine)) failed(error, () => readAddress(address));
        },
      );
    },
    [failed, service, stale, stop],
  );

  // The request, once.
  useEffect(() => {
    const started = transport.start({
      request: (r, from) => {
        request.current = r;
        setOrigin(from);
        if (r.method === 'refused') return stop({ kind: 'invalid', code: r.error.code, reason: r.error.reason, ...(r.error.message ? { detail: r.error.message } : {}) });
        if (r.method === 'getAddress') {
          const last = service.lastWallet();
          return last ? readAddress(last) : setScreen({ name: 'signin' });
        }
        if (r.opts.networkPassphrase !== null && r.opts.networkPassphrase !== service.networkPassphrase) return stop({ kind: 'network', asked: r.opts.networkPassphrase });
        const last = service.lastWallet();
        const account = r.opts.address ?? last;
        if (account === null) return stop({ kind: 'invalid', code: -3, reason: 'address-mismatch', detail: 'Connect first: no wallet is known on this device.' });
        if (last !== null && last !== account) {
          // Another passkey may still be this wallet's: the answer waits for the person.
          held.current = protocolError('address-mismatch');
          return setScreen({ name: 'stop', stop: { kind: 'other-wallet', asked: account, last }, brief: null, open: true });
        }
        prepare(r, account);
      },
      cancel: () => {
        service.passkeyPrompt.cancel();
        service.release();
        transport.close();
      },
    });
    if (started === 'no-opener') setScreen({ name: 'direct' });
    // Started once for the page's life.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Left too long: the site hears it, nothing is signed. The deadline holds while the page is busy
  // (a passkey, a check, a send); once it is back on a screen that waits for the person, it ends there.
  useEffect(() => {
    if (origin !== null && deadline.current === null) deadline.current = Date.now() + (dev?.decisionMs ?? DECISION_MS);
  }, [origin, dev?.decisionMs]);
  useEffect(() => {
    const at = deadline.current;
    const deciding = screen.name === 'confirm' || screen.name === 'connect' || screen.name === 'signin' || (screen.name === 'unavailable' && screen.retry !== null) || (screen.name === 'stop' && screen.open);
    if (at === null || !deciding || transport.answered) return;
    const timer = setTimeout(() => {
      if (transport.answered) return;
      epoch.current += 1;
      service.passkeyPrompt.cancel();
      service.release();
      stop({ kind: 'timeout' });
    }, Math.max(0, at - Date.now()));
    return () => clearTimeout(timer);
  }, [origin, screen, service, stop, transport]);

  const done = useCallback(
    (review: Review, signed: Signed) => {
      if (signed.kind === 'entry') {
        answer({ result: { signedAuthEntry: signed.signedAuthEntry, signerAddress: signed.signerAddress } });
        setScreen({ name: 'returning' });
        closeSoon();
        return;
      }
      if (!review.submit) {
        answer({ result: { signedTxXdr: signed.signedTxXdr, signerAddress: signed.signerAddress } });
        setScreen({ name: 'returning' });
        closeSoon();
        return;
      }
      setScreen({ name: 'sending', review });
      // The envelope handed over last: what the site holds if this ends without an answer.
      let last: { signedTxXdr: string; txHash: string } = { signedTxXdr: signed.signedTxXdr, txHash: signed.txHash };
      const handOver = (data: { signedTxXdr: string; txHash: string }) => {
        last = data;
        transport.signed(data);
      };
      const unknown = (sent: { signedTxXdr: string; txHash: string }) => {
        answer({ error: protocolError('outcome-unknown'), result: { signedTxXdr: sent.signedTxXdr, signerAddress: signed.signerAddress, txHash: sent.txHash, status: 'unknown' } });
        setScreen({ name: 'no-answer', review });
      };
      void service.send(handOver).then(
        (sent) => {
          switch (sent.status) {
            case 'success':
              answer({ result: { signedTxXdr: sent.signedTxXdr, signerAddress: signed.signerAddress, txHash: sent.txHash, status: 'success' } });
              setScreen({ name: 'done', review });
              closeSoon();
              return;
            case 'failed':
              answer({
                error: protocolError('transaction-failed', [...sent.codes, ...sent.events]),
                result: { signedTxXdr: sent.signedTxXdr, signerAddress: signed.signerAddress, txHash: sent.txHash, status: 'failed' },
              });
              setScreen({ name: 'failed', review, code: sent.codes.at(-1) ?? null });
              return;
            case 'refused':
              answer({ error: protocolError('submission-failed', sent.codes) });
              setScreen({ name: 'not-sent', review, code: sent.codes[0] ?? null, expired: false });
              return;
            case 'expired':
              answer({ error: protocolError('transaction-expired') });
              setScreen({ name: 'not-sent', review, code: null, expired: true });
              return;
            case 'unknown':
              return unknown(sent);
          }
        },
        // Handed over already, and maybe sent: the site holds the transaction and can look it up.
        () => unknown(last),
      );
    },
    [answer, closeSoon, service, transport],
  );

  // The tap: the passkey prompt starts before anything else.
  const confirm = useCallback(
    (review: Review) => {
      const approving = service.approve();
      setScreen({ name: 'passkey', review });
      void approving.then(
        (a) => {
          if (transport.answered) return;
          if (a.ok) return done(review, a.signed);
          if ('stop' in a) return stop(a.stop, review);
          if (a.reason === 'network') {
            answer({ error: protocolError('rpc-unavailable') });
            return setScreen({ name: 'unavailable', retry: null });
          }
          setScreen({ name: 'confirm', review, failed: true });
        },
        // It may have signed before it failed: no Try again here.
        (error: unknown) => {
          if (!transport.answered) failed(error, null);
        },
      );
    },
    [answer, done, failed, service, stop, transport],
  );

  const anotherPasskey = useCallback(
    (account: string, then: () => void) => {
      const from = screenRef.current;
      void service.choosePasskey(account).then(
        (chosen) => {
          if (transport.answered) return;
          if (chosen.ok) return then();
          if (chosen.reason === 'other-wallet') {
            held.current = null;
            answer({ error: protocolError('address-mismatch') });
            const s = screenRef.current;
            if (s.name === 'stop') setScreen({ ...s, open: false });
            else stop({ kind: 'invalid', code: -3, reason: 'address-mismatch' });
          } else if (chosen.reason === 'not-ready') {
            held.current = null;
            stop({ kind: 'not-ready' });
          }
        },
        // Nothing was signed: Try again goes back to where the person was.
        (error: unknown) => {
          if (!transport.answered) failed(error, () => setScreen(from));
        },
      );
    },
    [answer, failed, service, stop, transport],
  );

  const reject = useCallback(() => {
    service.passkeyPrompt.cancel();
    answer({ error: protocolError('user-rejected') });
    service.release();
    transport.close();
  }, [answer, service, transport]);

  /** A screen again; a Connect screen still without its fee account reads it again. */
  const back = useCallback(
    (from: Screen) => {
      if (from.name === 'connect' && from.feeAccount === null) readAddress(from.address);
      else setScreen(from);
    },
    [readAddress],
  );

  // The tap: any passkey of this site, started at once. Nothing goes to the site until Connect.
  // Cancelled: the screen stays as it was. From "Sign in to connect", or "Use another wallet".
  const signingIn = useRef(false);
  const signIn = useCallback(
    (from: Screen) => {
      if (signingIn.current) return;
      signingIn.current = true;
      const mine = ++epoch.current;
      void service
        .signIn()
        .then(
          (s) => {
            if (stale(mine)) return;
            if (s.ok) setScreen({ name: 'connect', address: s.address, feeAccount: s.feeAccount });
            // Not set up, a passkey whose rule is gone, a browser without PRF: the wallet says more.
            else if (s.reason !== 'cancelled') stop({ kind: 'not-ready' });
            // Cancelled: back as it was, its read (passed over by this sign-in) done again if it had not finished.
            else back(from);
          },
          (error: unknown) => {
            if (!stale(mine)) failed(error, () => back(from));
          },
        )
        .finally(() => {
          signingIn.current = false;
        });
    },
    [back, failed, service, stale, stop],
  );

  const toWallet = useCallback(() => {
    if (held.current) answer({ error: held.current });
    else if (request.current && !transport.answered) answer({ error: protocolError('account-not-ready') });
    goToWallet();
  }, [answer, goToWallet, transport]);

  // The arguments' names, asked for once the call is on screen; each call's filled in when it comes,
  // kept with its review only, so an answer that comes late lands nowhere else.
  const [names, setNames] = useState<{ review: Review; byCall: ReadonlyMap<CallView, readonly string[]> } | null>(null);
  const shown = screen.name === 'confirm' || screen.name === 'passkey' ? screen.review : null;
  useEffect(() => {
    if (!shown) return;
    let live = true;
    // A token call on a known asset keeps the token interface's names; its inner calls are asked for.
    for (const call of [...(shown.token ? [] : [shown.call]), ...shown.inner]) {
      service.argumentNames(call).then(
        (found) => {
          if (live && found) setNames((n) => ({ review: shown, byCall: new Map(n?.review === shown ? n.byCall : []).set(call, found) }));
        },
        () => undefined,
      );
    }
    return () => {
      live = false;
    };
  }, [shown, service]);

  // Development: confirm as soon as the button is live.
  const armedForDev = useArmed(ARM_MS);
  const devStarted = useRef(false);
  useEffect(() => {
    if (dev?.autoAnotherWallet && screen.name === 'connect' && screen.feeAccount !== null && !devStarted.current) {
      devStarted.current = true;
      signIn(screen);
    }
  }, [dev?.autoAnotherWallet, screen, signIn]);
  useEffect(() => {
    if (dev?.autoApprove && screen.name === 'confirm' && armedForDev && !devStarted.current) {
      devStarted.current = true;
      confirm(screen.review);
    }
  }, [dev?.autoApprove, screen, armedForDev, confirm]);

  const site = origin ? siteName(origin) : '';
  const title = titleOf(m, screen);
  usePopupPage(title, screen.name === 'stop' ? `stop-${screen.stop.kind}-${screen.open}` : screen.name === 'confirm' ? `confirm-${screen.failed}` : screen.name);

  const asker = origin ? <Asker origin={origin} /> : null;

  switch (screen.name) {
    case 'waiting':
    case 'checking':
      return (
        <Popup>
          {asker}
          <Result mark="wait" title={m.connect.checking} />
        </Popup>
      );
    case 'direct':
      return (
        <Popup decide={<button className="btn" type="button" onClick={goToWallet}>{m.common.openMyWallet}</button>}>
          <Result mark="wait" title={m.connect.directTitle}>
            <p className="lead">{m.connect.directLead}</p>
          </Result>
        </Popup>
      );
    case 'connect':
      return (
        <Popup
          decide={
            <Decide
              primary={m.connect.connect}
              ready={screen.feeAccount !== null}
              onPrimary={() => {
                answer({ result: { address: screen.address, sourceAccount: screen.feeAccount } });
                setScreen({ name: 'returning' });
                closeSoon();
              }}
              links={[{ label: m.common.cancel, onClick: reject }]}
            />
          }
        >
          {asker}
          <Title>{m.connect.connectTitle}</Title>
          <ManateeGreeting />
          <div className="callcard slim">
            <div className="fact">
              <span>{m.connect.yourAddress}</span>
              <b>
                <code>{shortAddress(screen.address)}</code>
              </b>
            </div>
          </div>
          <button className="link another" type="button" onClick={() => signIn(screen)}>
            {m.connect.useAnotherWallet}
          </button>
          <p className="hint">{m.connect.connectHint}</p>
        </Popup>
      );
    case 'signin':
      return (
        <Popup decide={<Decide primary={m.connect.signIn} keyIcon ready onPrimary={() => signIn(screen)} links={[{ label: m.connect.createWallet, onClick: toWallet }]} />}>
          {asker}
          <Title>{m.connect.signInTitle}</Title>
          <ManateeGreeting />
        </Popup>
      );
    case 'confirm':
    case 'passkey': {
      const review = screen.review;
      const account = request.current && request.current.method !== 'getAddress' && request.current.method !== 'refused' ? (request.current.opts.address ?? service.lastWallet()) : null;
      const links = [
        ...(screen.name === 'confirm' && screen.failed && account ? [{ label: m.connect.useAnotherPasskey, onClick: () => anotherPasskey(account, () => setScreen({ name: 'confirm', review, failed: false })) }] : []),
        { label: m.connect.reject, onClick: reject },
      ];
      return (
        <Popup
          decide={
            screen.name === 'passkey' ? (
              <>
                <PasskeyPanel control={service.passkeyPrompt} />
                <button className="link" type="button" onClick={() => service.passkeyPrompt.cancel()}>
                  {m.common.cancel}
                </button>
              </>
            ) : (
              <Decide primary={m.passkey.confirmButton} keyIcon ready onPrimary={() => confirm(review)} links={links} />
            )
          }
        >
          {asker}
          <Title>{review.token ? tokenTitle(m, review.token) : m.connect.callTitle}</Title>
          {screen.name === 'passkey' ? <Brief call={review.call} token={review.token} /> : <ReviewBody review={review} site={site} service={service} names={names?.review === review ? names.byCall : null} />}
        </Popup>
      );
    }
    case 'returning':
      return (
        <Popup>
          {asker}
          <Result mark="done" title={m.connect.confirmed}>
            <GoingBack site={site} />
          </Result>
        </Popup>
      );
    case 'sending':
      return (
        <Popup>
          {asker}
          <Result mark="wait" title={m.connect.sending}>
            <Brief call={screen.review.call} token={screen.review.token} />
          </Result>
        </Popup>
      );
    case 'done':
      return (
        <Popup>
          {asker}
          <Result mark="done" title={m.connect.done}>
            <Brief call={screen.review.call} token={screen.review.token} />
            <GoingBack site={site} />
          </Result>
        </Popup>
      );
    case 'failed':
    case 'not-sent':
      return (
        <Popup decide={<BackButton site={site} onClose={close} />}>
          {asker}
          <Result mark="bad" title={screen.name === 'failed' ? m.connect.failed : m.connect.notSent}>
            <Brief call={screen.review.call} token={screen.review.token} />
            <p className="lead">{screen.name === 'failed' ? m.connect.failedLead : screen.expired ? m.connect.expiredLead : m.connect.turnedDown}</p>
            {screen.code && (
              <p className="reason">
                <code>{screen.code}</code>
              </p>
            )}
          </Result>
        </Popup>
      );
    case 'no-answer':
      return (
        <Popup decide={<BackButton site={site} onClose={close} />}>
          {asker}
          <Result mark="bad" title={m.status.notConfirmed}>
            <Brief call={screen.review.call} token={screen.review.token} />
            <p className="lead">{m.connect.noAnswer(site)}</p>
          </Result>
        </Popup>
      );
    case 'unavailable':
      return (
        <Popup
          decide={
            screen.retry ? (
              <Decide primary={m.common.tryAgain} ready onPrimary={screen.retry} links={[{ label: m.common.close, onClick: close }]} />
            ) : (
              <CloseButton onClose={close} />
            )
          }
        >
          {asker}
          <Result mark="bad" title={m.common.networkProblem} />
        </Popup>
      );
    case 'stop':
      return (
        <StopScreen
          stop={screen.stop}
          open={screen.open}
          brief={screen.brief}
          asker={asker}
          site={site}
          here={here}
          onClose={close}
          onWallet={toWallet}
          onAnotherPasskey={() => {
            const s = screen.stop;
            const r = request.current;
            if (s.kind !== 'other-wallet' || !r || (r.method !== 'signTransaction' && r.method !== 'signAuthEntry')) return;
            anotherPasskey(s.asked, () => {
              held.current = null;
              prepare(r, s.asked);
            });
          }}
        />
      );
  }
}

/** The document's title, and focus on the page title whenever `step` changes. */
function usePopupPage(title: string, step: string): void {
  const brand = useMessages().common.brand;
  useEffect(() => {
    document.title = `${title} – ${brand}`;
  }, [title, brand]);
  usePageFocus(step);
}

function titleOf(m: Messages, s: Screen): string {
  switch (s.name) {
    case 'waiting':
    case 'checking':
      return m.connect.checking;
    case 'direct':
      return m.connect.directTitle;
    case 'connect':
      return m.connect.connectTitle;
    case 'signin':
      return m.connect.signInTitle;
    case 'confirm':
    case 'passkey':
      return s.review.token ? tokenTitle(m, s.review.token) : m.connect.callTitle;
    case 'returning':
      return m.connect.confirmed;
    case 'sending':
      return m.connect.sending;
    case 'done':
      return m.connect.done;
    case 'failed':
      return m.connect.failed;
    case 'not-sent':
      return m.connect.notSent;
    case 'no-answer':
      return m.status.notConfirmed;
    case 'unavailable':
      return m.common.networkProblem;
    case 'stop':
      return stopTitle(m, s.stop);
  }
}

function stopTitle(m: Messages, s: Stop): string {
  switch (s.kind) {
    case 'would-fail':
      return m.connect.wouldFail;
    case 'fee-low':
      return m.connect.feeLow;
    case 'refused':
      return m.connect.refused;
    case 'network':
      return m.connect.wrongNetwork;
    case 'other-wallet':
      return m.connect.otherWallet;
    case 'timeout':
      return m.connect.timeout;
    case 'not-ready':
      return m.connect.notReady;
    case 'invalid':
      return m.connect.cannotDo;
  }
}

function ManateeGreeting() {
  return <Manatee className="greet" />;
}

/**
 * What the call does to the wallet's tokens, the call, what else it may do as
 * the wallet, and the fee, with the calls it makes inside behind a link
 * beside it. A token call: what it does, with the call as it is behind the link.
 */
function ReviewBody({ review, site, service, names }: { review: Review; site: string; service: ConnectService; names: ReadonlyMap<CallView, readonly string[]> | null }) {
  const m = useMessages();
  const fmt = useFormatXlm();
  const [open, setOpen] = useState(false);
  const rawId = useId();
  const fee =
    review.fee !== null ? (
      <p className="fee">
        <span>{m.review.networkFee}</span>
        <b>{m.review.about(fmt(review.fee, { maxDecimals: 4 }))}</b>
      </p>
    ) : null;
  return (
    <>
      {review.kind === 'entry' && review.minutes !== null && <p className="notice">{m.connect.entryNotice(site, review.minutes)}</p>}
      {review.token ? (
        <>
          <TokenCard token={review.token} />
          <CallToggle label={m.connect.callTitle} open={open} controls={rawId} onToggle={() => setOpen((o) => !o)} fee={fee} />
          <CallCard call={review.call} names={review.token.names} className="raw" id={rawId} hidden={!open} />
        </>
      ) : (
        <>
          <ChangesCard changes={review.changes} allowances={review.allowances} decimalsOf={(contract) => service.tokenDecimals(contract)} />
          <CallCard call={review.call} names={names?.get(review.call)} />
        </>
      )}
      {review.inner.length > 0 && (
        <div className="inner">
          <h2>{m.connect.inner(review.inner.length)}</h2>
          {review.inner.map((call, i) => (
            <CallCard key={i} call={call} names={names?.get(call)} />
          ))}
        </div>
      )}
      {!review.token &&
        (review.inside.length > 0 ? (
          <>
            <CallToggle label={m.connect.inside(review.inside.length)} open={open} controls={rawId} onToggle={() => setOpen((o) => !o)} fee={fee} />
            <InsideCard calls={review.inside} namesOf={(call) => service.argumentNames(call)} id={rawId} hidden={!open} />
          </>
        ) : (
          fee
        ))}
    </>
  );
}

/** The decision on the bed: one button, live only after ARM_MS, and links under it. */
function Decide({
  primary,
  onPrimary,
  ready,
  keyIcon,
  links,
}: {
  primary: string;
  onPrimary: () => void;
  ready: boolean;
  keyIcon?: boolean;
  links: { label: string; onClick: () => void }[];
}) {
  const armed = useArmed(ARM_MS);
  const live = armed && ready;
  return (
    <>
      <button
        className="btn"
        type="button"
        aria-disabled={!live || undefined}
        aria-busy={!ready || undefined}
        onClick={() => {
          if (live) onPrimary();
        }}
      >
        {keyIcon && <KeyIcon />}
        {primary}
      </button>
      {links.map((l) => (
        <button key={l.label} className="link" type="button" onClick={l.onClick}>
          {l.label}
        </button>
      ))}
    </>
  );
}

function CloseButton({ onClose }: { onClose: () => void }) {
  const m = useMessages();
  return (
    <button className="btn" type="button" onClick={onClose}>
      {m.common.close}
    </button>
  );
}

/** Closes the window, which takes the person back to the site. */
function BackButton({ site, onClose }: { site: string; onClose: () => void }) {
  const m = useMessages();
  return (
    <button className="btn" type="button" onClick={onClose}>
      {m.connect.backTo(site)}
    </button>
  );
}

function StopScreen({
  stop,
  open,
  brief,
  asker,
  site,
  here,
  onClose,
  onWallet,
  onAnotherPasskey,
}: {
  stop: Stop;
  open: boolean;
  brief: Review | null;
  asker: ReactNode;
  site: string;
  here: string;
  onClose: () => void;
  onWallet: () => void;
  onAnotherPasskey: () => void;
}) {
  const m = useMessages();
  const title = stopTitle(m, stop);
  const toWallet = stop.kind === 'fee-low' || stop.kind === 'not-ready';
  const decide =
    stop.kind === 'other-wallet' && open ? (
      <Decide primary={m.connect.useAnotherPasskey} keyIcon ready onPrimary={onAnotherPasskey} links={[{ label: m.common.close, onClick: onClose }]} />
    ) : toWallet ? (
      <Decide primary={m.common.openMyWallet} ready onPrimary={onWallet} links={[{ label: m.common.close, onClick: onClose }]} />
    ) : (
      <CloseButton onClose={onClose} />
    );
  return (
    <Popup decide={decide}>
      {asker}
      <Result mark="bad" title={title}>
        {brief && (stop.kind === 'would-fail' || stop.kind === 'invalid') && <Brief call={brief.call} token={brief.token} />}
        <StopLead stop={stop} site={site} here={here} />
      </Result>
    </Popup>
  );
}

function StopLead({ stop, site, here }: { stop: Stop; site: string; here: string }) {
  const m = useMessages();
  switch (stop.kind) {
    case 'would-fail':
      return (
        <>
          <p className="lead">{m.connect.nothingSent}</p>
          {stop.detail && (
            <p className="reason">
              <code>{stop.detail}</code>
            </p>
          )}
        </>
      );
    case 'fee-low':
      return <p className="lead">{m.connect.feeLowLead(site)}</p>;
    case 'not-ready':
      return <p className="lead">{m.connect.notReadyLead(site)}</p>;
    case 'refused':
      return <p className="lead">{m.connect.refusedLead}</p>;
    case 'network':
      return <p className="lead">{m.connect.wrongNetworkLead(networkName(m, stop.asked), here)}</p>;
    case 'other-wallet':
      return <p className="lead">{m.connect.otherWalletLead(shortAddress(stop.asked), shortAddress(stop.last))}</p>;
    case 'timeout':
      return <p className="lead">{m.connect.nothingSent}</p>;
    case 'invalid':
      return (
        <>
          <p className="lead">{m.connect.nothingSent}</p>
          <p className="reason">
            <code>{stop.reason}</code>
          </p>
        </>
      );
  }
}
