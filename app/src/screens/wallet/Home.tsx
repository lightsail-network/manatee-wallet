import { Link } from 'react-router';
import { shortAddress } from '../../lib/address';
import type { HeldAsset } from '../../lib/assets';
import { AssetName, Bed, Brand, Bubbles, Coin, CopyButton, cx, Manatee, MoreLink, NetworkProblem, Screen, Sea, Shore } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import { useSession, useWalletService } from '../../wallet/context';
import { explorerContract, PATHS } from '../../app/paths';
import { useNetworkId } from '../../app/network';
import { usePage } from '../../app/usePage';
import { incomingAssets, useBalances } from './useBalances';
import { amountStyle } from './amountStyle';
import { useSendFlow } from './sendFlow';
import { useSwapFlow } from './swapFlow';
import { useOnce } from '../../app/useOnce';
import { FoldedAssets } from './FoldedAssets';
import { PendingNotice, usePendingSubmission } from './PendingSubmission';

export function Home() {
  const network = useNetworkId();
  const m = useMessages();
  const fmt = useFormatXlm();
  const session = useSession();
  const activity = explorerContract(network, session.address);
  const { read, value: balances, retry } = useBalances({ live: true });
  const balanceText = balances ? fmt(balances.wallet, { maxDecimals: 2 }) : '';
  const flow = useSendFlow();
  const swapFlow = useSwapFlow();
  const pendingSend = usePendingSubmission('send');
  const pendingSwap = usePendingSubmission('swap');
  const { canSwap } = useWalletService();
  const postQuantum = session.passkey.protection === 'post-quantum';
  usePage(m.common.brand);
  // Back home, a send or swap in progress is over.
  useOnce(() => {
    flow.clear();
    swapFlow.clear();
  });

  return (
    <Screen group="wallet" wide className="home">
      <Shore>
        <Brand />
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

              {incomingAssets(balances).map(({ id, code, balance }) => (
                <p className="incoming" role="status" key={id}>
                  <Bubbles />
                  {m.home.incoming(fmt(balance), code)}
                </p>
              ))}

              <p className="addr-copy">
                <span className="vh">{m.home.walletAddress}</span>
                <code>{shortAddress(session.address)}</code>
                <CopyButton text={session.address} label={m.common.copyAddress} />
              </p>
            </div>

            <div className={cx('actions', canSwap && 'three')}>
              <Link className="btn" to={PATHS.send}>
                {m.home.send}
              </Link>
              <Link className="btn quiet" to={PATHS.receive}>
                {m.home.receive}
              </Link>
              {canSwap && (
                <Link className="btn quiet" to={PATHS.swap}>
                  {m.home.swap}
                </Link>
              )}
            </div>

            {balances && balances.assets.length > 0 && <Holdings assets={balances.assets} />}

            {pendingSend && <PendingNotice ticket={pendingSend} />}
            {pendingSwap && <PendingNotice ticket={pendingSwap} />}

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

      {/* The one way into settings: under the passkey in use on a phone, beside it in a wide window. */}
      <Bed as="section" label={m.home.manage}>
        <div className="key">
          <p>
            <b>{session.passkey.name}</b>
            <span className="here">{m.home.inUse}</span>
          </p>
          <span className={postQuantum ? 'tag strong' : 'tag'}>{postQuantum ? m.common.postQuantum : m.common.standard}</span>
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
      <FoldedAssets assets={assets} row={row} className="holdings" />
    </section>
  );
}
