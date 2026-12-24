// The authorisation page: one request from the site that opened this window,
// shown, decided, answered. The screens are here; what moves from one to the
// next, and what the site hears, is in useRequest.ts.
//
// Leaving for the wallet is always a full page load ("Open my wallet"): this
// page never shows the wallet's own screens.

import { type ReactNode, useEffect, useId, useState } from 'react';
import { FeeLow } from '../design/components/FeeLow';
import { Manatee } from '../design/components/Manatee';
import { PasskeyPanel } from '../design/components/PasskeyPanel';
import { Title } from '../design/components/Title';
import { TopUpMove } from '../design/components/TopUpMove';
import { usePageFocus } from '../design/components/usePageFocus';
import { useFormatXlm, useMessages, type Messages } from '../i18n';
import { shortAddress } from '../lib/address';
import type { CallView } from './describe';
import { siteName } from './protocol';
import type { ConnectService, Review, Stop } from './service';
import type { Transport } from './transport';
import { Asker, Brief, CallCard, CallToggle, ChangesCard, GoingBack, InsideCard, KeyIcon, Popup, Result, TokenCard, tokenTitle, useArmed } from './ui';
import { ARM_MS, type ConnectDev, type Screen, useRequest } from './useRequest';

export type { ConnectDev };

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
  const fmt = useFormatXlm();
  const { screen, origin, names, accountAsked, connect, signIn, confirm, openTopUp, topUp, showCall, anotherPasskey, passkeyOfAsked, reject, close, toWallet } = useRequest({ service, transport, goToWallet, dev });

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
              ready={screen.checked}
              onPrimary={() => connect(screen.address)}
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
      const short = screen.name === 'confirm' ? screen.topUp : null;
      const account = accountAsked();
      const links = [
        ...(screen.name === 'confirm' && screen.failed && account ? [{ label: m.connect.useAnotherPasskey, onClick: () => anotherPasskey(account, () => showCall(review, short)) }] : []),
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
            ) : short ? (
              <>
                {screen.name === 'confirm' && screen.notToppedUp && (
                  <p className="outcome" role="alert">
                    {screen.notToppedUp === 'failed' ? m.connect.nothingSent : m.status.noAnswer}
                  </p>
                )}
                <FeeLow fee={short.forFee} has={short.feeNow} />
                <Decide primary={m.home.topUp} ready onPrimary={() => openTopUp(review, short)} links={links} />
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
    case 'top-up': {
      const { review, topUp: quote } = screen;
      return (
        <Popup
          decide={
            screen.asking ? (
              <>
                <PasskeyPanel control={service.passkeyPrompt} />
                <button className="link" type="button" onClick={() => service.passkeyPrompt.cancel()}>
                  {m.common.cancel}
                </button>
              </>
            ) : (
              <Decide
                primary={m.passkey.confirmButton}
                keyIcon
                ready
                onPrimary={() => topUp(review, quote)}
                links={[{ label: m.common.back, onClick: () => showCall(review, quote) }]}
              />
            )
          }
        >
          {asker}
          <Title>{m.topUp.title}</Title>
          {quote.forFee !== null && <p className="lead">{m.topUp.forFee(fmt(quote.forFee))}</p>}
          <TopUpMove quote={quote} />
        </Popup>
      );
    }
    case 'topping-up':
      return (
        <Popup>
          {asker}
          <Result mark="wait" title={m.topUp.moving}>
            <p className="lead">{m.topUp.movingWhat(fmt(screen.topUp.move))}</p>
          </Result>
        </Popup>
      );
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
    case 'not-sent':
      return (
        <Popup decide={<BackButton site={site} onClose={close} />}>
          {asker}
          <Result mark="bad" title={m.connect.notSent}>
            <Brief call={screen.review.call} token={screen.review.token} />
            <p className="lead">{screen.why === 'unreachable' ? m.connect.nothingSent : m.connect.turnedDown}</p>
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
          onAnotherPasskey={() => passkeyOfAsked(screen.stop)}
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
    case 'top-up':
      return m.topUp.title;
    case 'topping-up':
      return m.topUp.moving;
    case 'returning':
      return m.connect.confirmed;
    case 'sending':
      return m.connect.sending;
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
        <b>{m.review.about(fmt(review.fee))}</b>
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
  const fmt = useFormatXlm();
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
      return <p className="lead">{m.connect.feeLowLead(fmt(stop.fee), site)}</p>;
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
