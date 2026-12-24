// What happens to the site's one request, from its arrival to the answer.
// The screens follow it:
//
//   waiting → checking → confirm → passkey → returning (signAuthEntry, closes)
//                                          → sending → returning (closes)
//                                                    / not sent, no answer (stay)
//   confirm → top up → passkey → topping up → checking (a fee the fee balance does not cover)
//   getAddress: connect, or sign in then connect
//   stops: the reason, and Close; the site hears at once
//
// submitOperations is answered with the site's requestId as soon as the
// network takes the transaction, and the page closes: the site looks the
// outcome up. Without a clear answer from the network the site gets its
// requestId too, and the page stays.

import { useCallback, useEffect, useRef, useState } from 'react';
import { isNetworkUnavailable } from '../wallet/errors';
import type { TopUpQuote } from '../wallet/types';
import type { CallView } from './describe';
import { type Answer, type HandOver, type ProtocolError, type Request, protocolError } from './protocol';
import type { ConnectService, OperationsSending, Review, Signed, SigningRequest, Stop, TopUpFailure } from './service';
import { stopError } from './stops';
import type { Transport } from './transport';
import { useArmed } from './ui';

/** How long a request waits for a decision; again as long after a top-up. */
export const DECISION_MS = 5 * 60_000;
/** A button that decides is live this long after the page shows (a double click that opened the window cannot land on it). */
export const ARM_MS = 600;
/** How long a result shows before the window closes itself. */
const CLOSE_AFTER_MS = 1_500;

export type Screen =
  | { name: 'waiting' }
  | { name: 'direct' }
  | { name: 'checking' }
  /** `checked`: the wallet was read and is set up; Connect waits for it. */
  | { name: 'connect'; address: string; checked: boolean }
  | { name: 'signin' }
  /** `topUp`: what the fee balance needs before the request can be confirmed; `notToppedUp`: how the last try at it ended. */
  | { name: 'confirm'; review: Review; topUp: TopUpQuote | null; failed: boolean; notToppedUp?: TopUpFailure | undefined }
  /** The same request's top-up; `asking`: its passkey. */
  | { name: 'top-up'; review: Review; topUp: TopUpQuote; asking: boolean }
  | { name: 'topping-up'; topUp: TopUpQuote }
  | { name: 'passkey'; review: Review }
  | { name: 'returning' }
  | { name: 'sending'; review: Review }
  /** Refused when sent, or not acknowledged by the site: nothing happened. */
  | { name: 'not-sent'; review: Review; code: string | null; why: 'refused' | 'unreachable' }
  | { name: 'no-answer'; review: Review }
  /** The network could not be reached: `retry` while nothing was signed. */
  | { name: 'unavailable'; retry: (() => void) | null }
  /** `brief`: the call the stop is about, shown in one line. */
  | { name: 'stop'; stop: Stop; brief: Review | null; open: boolean };

/** The requests that ask for a signature. */
type ToSign = Extract<Request, { method: 'signAuthEntry' | 'submitOperations' }>;

/** A request for a signature with the account it is for: the one it names, or the wallet used last here. Null for any other, or with neither. */
function signingOf(r: Request | null, service: ConnectService): { request: ToSign; account: string } | null {
  if (r?.method !== 'signAuthEntry' && r?.method !== 'submitOperations') return null;
  const account = r.opts.address ?? service.lastWallet();
  return account === null ? null : { request: r, account };
}

export interface ConnectDev {
  /** Confirms as soon as the button is live (the panel still waits for its tap). */
  autoApprove?: boolean;
  /** Opens the top-up of a request the fee balance does not cover, or confirms it too. */
  autoTopUp?: 'open' | 'confirm';
  /** Overrides DECISION_MS. */
  decisionMs?: number;
  /** Taps "Use another wallet" once the Connect screen has its wallet. */
  autoAnotherWallet?: boolean;
}

/** The request's screen, and what its buttons do. */
export function useRequest({
  service,
  transport,
  goToWallet,
  dev,
}: {
  service: ConnectService;
  transport: Transport;
  goToWallet: () => void;
  dev: ConnectDev | undefined;
}) {
  const [screen, setScreen] = useState<Screen>({ name: 'waiting' });
  const [origin, setOrigin] = useState<string | null>(null);
  const request = useRef<Request | null>(null);
  /** The answer a screen holds back until the person closes it (a different wallet, an unreachable network). */
  const held = useRef<ProtocolError | null>(null);
  const screenRef = useRef(screen);
  screenRef.current = screen;
  /** When the request stops waiting for a decision (DECISION_MS after it came, or after a top-up for it). */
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
    (r: ToSign, account: string, notToppedUp?: TopUpFailure) => {
      setScreen({ name: 'checking' });
      const mine = ++epoch.current;
      const signing: SigningRequest =
        r.method === 'submitOperations'
          ? { kind: 'operations', operations: r.operations, memo: r.opts.memo, preconditions: r.opts.preconditions, account }
          : { kind: 'entry', preimage: r.authEntry, account };
      service.prepare(signing).then(
        (prepared) => {
          if (stale(mine)) return;
          if (prepared.ok) setScreen({ name: 'confirm', review: prepared.review, topUp: prepared.topUp, failed: false, notToppedUp });
          else stop(prepared.stop);
        },
        (error: unknown) => {
          if (!stale(mine)) failed(error, () => prepare(r, account, notToppedUp));
        },
      );
    },
    [failed, service, stale, stop],
  );

  const readAddress = useCallback(
    (address: string) => {
      setScreen({ name: 'connect', address, checked: false });
      const mine = ++epoch.current;
      service.walletAddress(address).then(
        (w) => {
          if (stale(mine)) return;
          if (w.ok) setScreen({ name: 'connect', address: w.address, checked: true });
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
        const signing = signingOf(r, service);
        if (signing === null) return stop({ kind: 'invalid', code: -3, reason: 'address-mismatch', detail: 'Connect first: no wallet is known on this device.' });
        const { account } = signing;
        const last = service.lastWallet();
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
    const deciding = screen.name === 'confirm' || (screen.name === 'top-up' && !screen.asking) || screen.name === 'connect' || screen.name === 'signin' || (screen.name === 'unavailable' && screen.retry !== null) || (screen.name === 'stop' && screen.open);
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

  /**
   * submitOperations, signed: each envelope goes out only once the site holds
   * where to find its outcome; the site hears its requestId as soon as the network
   * takes one (or may have), and the page goes back to it.
   */
  const sendOperations = useCallback(
    (review: Review, requestId: string) => {
      let acknowledged = false;
      const handOver = (data: HandOver) =>
        transport.handOver(data).then(() => {
          acknowledged = true;
        });
      const sent = () => answer({ result: { requestId } });
      void service.sendOperations(handOver).then(
        (out: OperationsSending) => {
          switch (out.status) {
            case 'accepted':
              sent();
              setScreen({ name: 'returning' });
              closeSoon();
              return;
            case 'unknown':
              sent();
              setScreen({ name: 'no-answer', review });
              return;
            case 'refused':
              answer({ error: protocolError('submission-failed', out.codes) });
              setScreen({ name: 'not-sent', review, code: out.codes[0] ?? null, why: 'refused' });
              return;
            case 'unreachable':
              answer({ error: protocolError('site-unreachable') });
              setScreen({ name: 'not-sent', review, code: 'site-unreachable', why: 'unreachable' });
              return;
          }
        },
        (error: unknown) => {
          // Acknowledged, so maybe sent: the site looks it up by its requestId. Before that nothing went out.
          if (!acknowledged) return failed(error, null);
          sent();
          setScreen({ name: 'no-answer', review });
        },
      );
    },
    [answer, closeSoon, failed, service, transport],
  );

  const done = useCallback(
    (review: Review, signed: Signed) => {
      if (signed.kind === 'entry') {
        answer({ result: { signedAuthEntry: signed.signedAuthEntry, signerAddress: signed.signerAddress } });
        setScreen({ name: 'returning' });
        closeSoon();
        return;
      }
      // A transaction is signed only for submitOperations: it goes out once the site holds where to find it.
      const r = request.current;
      if (r?.method !== 'submitOperations') return failed(new Error('a transaction signed for another request'), null);
      setScreen({ name: 'sending', review });
      sendOperations(review, r.opts.requestId);
    },
    [answer, closeSoon, failed, sendOperations],
  );

  /** The same request, read again after a top-up. */
  const prepareAgain = useCallback((notToppedUp?: TopUpFailure) => {
    const signing = signingOf(request.current, service);
    if (signing) prepare(signing.request, signing.account, notToppedUp);
  }, [prepare, service]);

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
          setScreen({ name: 'confirm', review, topUp: null, failed: true });
        },
        // It may have signed before it failed: no Try again here.
        (error: unknown) => {
          if (!transport.answered) failed(error, null);
        },
      );
    },
    [answer, done, failed, service, stop, transport],
  );

  // The tap: the top-up's passkey. Once it is given the request is read again, whether the top-up went through or not.
  const topUp = useCallback(
    (review: Review, quote: TopUpQuote) => {
      const moving = service.topUp(() => {
        if (!transport.answered) setScreen({ name: 'topping-up', topUp: quote });
      });
      setScreen({ name: 'top-up', review, topUp: quote, asking: true });
      const again = (why?: TopUpFailure) => {
        deadline.current = Date.now() + (dev?.decisionMs ?? DECISION_MS);
        prepareAgain(why);
      };
      void moving.then(
        (t) => {
          if (transport.answered) return;
          if ('stop' in t) return stop(t.stop, review);
          if (t.ok) return again();
          if (t.reason === 'cancelled') return setScreen({ name: 'confirm', review, topUp: quote, failed: true });
          again(t.reason);
        },
        (error: unknown) => {
          if (!transport.answered) failed(error, () => again());
        },
      );
    },
    [dev?.decisionMs, failed, prepareAgain, service, stop, transport],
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
      if (from.name === 'connect' && !from.checked) readAddress(from.address);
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
            if (s.ok) setScreen({ name: 'connect', address: s.address, checked: true });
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
  const shown = screen.name === 'confirm' || screen.name === 'top-up' || screen.name === 'passkey' ? screen.review : null;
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
    if (dev?.autoAnotherWallet && screen.name === 'connect' && screen.checked && !devStarted.current) {
      devStarted.current = true;
      signIn(screen);
    }
  }, [dev?.autoAnotherWallet, screen, signIn]);
  useEffect(() => {
    if (!dev?.autoTopUp || devStarted.current) return;
    if (screen.name === 'confirm' && screen.topUp) setScreen({ name: 'top-up', review: screen.review, topUp: screen.topUp, asking: false });
    if (screen.name === 'top-up') {
      devStarted.current = true;
      if (dev.autoTopUp === 'confirm') topUp(screen.review, screen.topUp);
    }
  }, [dev?.autoTopUp, screen, topUp]);
  useEffect(() => {
    if (dev?.autoApprove && screen.name === 'confirm' && armedForDev && !devStarted.current) {
      devStarted.current = true;
      confirm(screen.review);
    }
  }, [dev?.autoApprove, screen, armedForDev, confirm]);

  const connect = (address: string) => {
    answer({ result: { address } });
    setScreen({ name: 'returning' });
    closeSoon();
  };
  const openTopUp = (review: Review, quote: TopUpQuote) => setScreen({ name: 'top-up', review, topUp: quote, asking: false });
  /** The call to confirm again: back from its top-up, or with another passkey chosen. */
  const showCall = (review: Review, quote: TopUpQuote | null) => setScreen({ name: 'confirm', review, topUp: quote, failed: false });
  /** The account the call on screen is for. */
  const accountAsked = () => signingOf(request.current, service)?.account;
  /** Stopped for a different wallet: with a passkey of the one asked for, the request goes on. */
  const passkeyOfAsked = (s: Stop) => {
    const r = request.current;
    if (s.kind !== 'other-wallet' || !r || (r.method !== 'signAuthEntry' && r.method !== 'submitOperations')) return;
    anotherPasskey(s.asked, () => {
      held.current = null;
      prepare(r, s.asked);
    });
  };

  return { screen, origin, names, accountAsked, connect, signIn, confirm, openTopUp, topUp, showCall, anotherPasskey, passkeyOfAsked, reject, close, toWallet };
}
