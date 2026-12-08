import { useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { shortAddress } from '../../lib/address';
import { foldAssets, type HeldAsset } from '../../lib/assets';
import { AssetName, Bed, Brand, Bubbles, ChevronDown, Coin, CopyButton, cx, Manatee, MoreLink, NetworkProblem, Screen, Sea, Shore } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import { useSession } from '../../wallet/context';
import { explorerContract, PATHS } from '../../app/paths';
import { useNetworkId } from '../../app/network';
import { usePage } from '../../app/usePage';
import { useBalances } from './useBalances';
import { useSendFlow } from './sendFlow';
import { useOnce } from '../../app/useOnce';
import { useDevState } from '../../app/devState';
import { PendingSendNotice, usePendingSend } from './PendingSend';

export function Home() {
  const network = useNetworkId();
  const m = useMessages();
  const fmt = useFormatXlm();
  const session = useSession();
  const activity = explorerContract(network, session.address);
  const { read, value: balances, retry } = useBalances({ live: true });
  const balanceText = balances ? fmt(balances.wallet, { maxDecimals: 2 }) : '';
  const flow = useSendFlow();
  const pendingSend = usePendingSend();
  usePage(m.common.brand);
  // Back home, a send in progress is over.
  useOnce(() => flow.clear());

  return (
    <Screen group="wallet" wide className="home">
      <Shore>
        <Brand />
        <Link to={PATHS.settings}>{m.common.settings}</Link>
      </Shore>

      <Sea toBed>
        <Manatee className="float" />

        {read.state === 'unavailable' ? (
          <div className="balance">
            <NetworkProblem onRetry={retry} />
          </div>
        ) : (
          <>
            <div className="balance">
              <h1 className="vh" tabIndex={-1} data-page-title="">
                {m.home.balance}
              </h1>
              {/* Two decimals here (rounded toward zero, never more than there is); the size follows the length, so a large balance still fits beside the manatee. */}
              <p className="amount" aria-busy={balances === null || undefined} style={amountStyle(balanceText)}>
                {balanceText || ' '}
                <small>{m.common.xlm}</small>
              </p>

              {balances?.incoming != null && (
                <p className="incoming" role="status">
                  <Bubbles />
                  {m.home.incoming(fmt(balances.incoming))}
                </p>
              )}

              <p className="addr-copy">
                <span className="vh">{m.home.walletAddress}</span>
                <code>{shortAddress(session.address)}</code>
                <CopyButton text={session.address} label={m.common.copyAddress} />
              </p>
            </div>

            <div className="actions">
              <Link className="btn" to={PATHS.send}>
                {m.home.send}
              </Link>
              <Link className="btn quiet" to={PATHS.receive}>
                {m.home.receive}
              </Link>
            </div>

            {balances && balances.assets.length > 0 && <Holdings assets={balances.assets} />}

            {pendingSend && <PendingSendNotice ticket={pendingSend} />}

            {session.unknownCode && <p className="notice warn">{m.home.unknownCode}</p>}

            {balances?.feeState === 'low' && (
              <div className="notice">
                <b>{m.home.lowTitle}</b>
                {m.home.lowLine(fmt(balances.fee))}
                <br />
                <Link className="btn small" to={PATHS.topUp}>
                  {m.home.topUp}
                </Link>
              </div>
            )}

            {balances?.feeState === 'empty' && (
              <div className="notice warn">
                <b>{m.home.emptyTitle}</b>
                {m.home.emptyLine(fmt(balances.feeTarget))}
                <br />
                <Link className="btn small" to={PATHS.feeAccount}>
                  {m.home.showFeeAccount}
                </Link>
              </div>
            )}

            {activity && (
              <a className="activity" href={activity} target="_blank" rel="noopener noreferrer">
                {m.home.activity}
              </a>
            )}
          </>
        )}
      </Sea>

      <Bed as="section" label={m.home.passkeySection}>
        <div className="key">
          <p>
            <b>{session.passkey.name}</b>
            <span className="here">{m.home.inUse}</span>
          </p>
          <span className={session.passkey.protection === 'post-quantum' ? 'tag strong' : 'tag'}>
            {session.passkey.protection === 'post-quantum' ? m.common.postQuantum : m.common.standard}
          </span>
        </div>
        <MoreLink to={PATHS.settings}>{m.home.manage}</MoreLink>
      </Bed>
    </Screen>
  );
}

/**
 * The other assets held: three rows, the rest folded behind a toggle row that
 * shows their icons and how many there are. A row opens Send with its asset.
 */
function Holdings({ assets }: { assets: HeldAsset[] }) {
  const m = useMessages();
  const fmt = useFormatXlm();
  // Development: ?state=open shows the fold open.
  const [open, setOpen] = useState(useDevState() === 'open');
  const { shown, folded } = foldAssets(assets);
  const row = (a: HeldAsset) => (
    <li key={a.id}>
      <Link className="holding" to={PATHS.send} state={{ asset: a.id }}>
        <Coin asset={a} />
        <AssetName asset={a} />
        <span className="bal">{fmt(a.balance)}</span>
      </Link>
    </li>
  );
  return (
    <section className="holdings-card" aria-labelledby="holdings-h">
      <h2 className="vh" id="holdings-h">
        {m.home.otherAssets}
      </h2>
      <ul className="holdings">{shown.map(row)}</ul>
      {folded.length > 0 && (
        <>
          {/* Closed, the folded rows are out of the tab order and the accessibility tree. */}
          <div className={cx('fold', open && 'open')} id="holdings-more" inert={!open}>
            <div>
              <ul className="holdings">{folded.map(row)}</ul>
            </div>
          </div>
          <button className="fold-toggle" type="button" aria-expanded={open} aria-controls="holdings-more" onClick={() => setOpen(!open)}>
            <span className="peek" aria-hidden="true">
              {folded.slice(0, 3).map((a) => (
                <Coin key={a.id} asset={a} />
              ))}
            </span>
            <span className="label">{open ? m.home.showLess : m.home.more(folded.length)}</span>
            <ChevronDown />
          </button>
        </>
      )}
    </section>
  );
}

/**
 * The balance's width in digits (separators count about half a digit), for
 * the stylesheet to size it so it fits its column: see .amount in wallet.css.
 */
function amountStyle(text: string): CSSProperties {
  const width = [...text].reduce((n, c) => n + (/\d/.test(c) ? 1 : 0.5), 0);
  return { '--digits': String(Math.max(width, 6)) } as CSSProperties;
}
