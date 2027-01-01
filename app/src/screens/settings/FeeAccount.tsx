import { Link } from 'react-router';
import { Address, BackLink, Bed, CopyButton, Dive, NetworkProblem, QrCode, Screen, Title } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import { useSession } from '../../wallet/context';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { RelayAssets } from '../wallet/RelayAssets';
import { useBalances } from '../wallet/useBalances';
import { KeepAmount } from './KeepAmount';

/** The G account shared by the wallet’s devices. */
export function FeeAccount() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const session = useSession();
  const { read, value: balances, retry } = useBalances({ live: true });
  usePage(m.feeAccount.title);
  return (
    <Screen group="settings" className="relay-account">
      <Dive>
        <BackLink to={PATHS.settings} label={m.common.settings} />
      </Dive>
      <Bed>
        <section>
          <Title>{m.feeAccount.title}</Title>
          <p className="lead">{m.feeAccount.lead}</p>
          {read.state === 'unavailable' ? (
            <NetworkProblem onRetry={retry} />
          ) : (
            <>
              <div className="section">
                <h2>{m.feeAccount.balance}</h2>
                <p className="figure">
                  {balances ? fmt(balances.fee) : ' '}
                  <small>{m.common.xlm}</small>
                </p>
                {balances && <p className="note">{m.feeAccount.locked(fmt(balances.feeLocked))}</p>}
                <p className="status" role="status">{balances && balances.incoming !== null && m.keep.moves(fmt(balances.incoming))}</p>
                {balances && <KeepAmount balances={balances} refresh={retry} />}
                <div className="stack">
                  <Link className="btn" to={PATHS.topUp}>{m.home.topUp}</Link>
                </div>
              </div>

              {balances && <RelayAssets accepted={balances.feeAssets} refresh={retry} />}

              <div className="section">
                <h2>{m.feeAccount.address}</h2>
                <QrCode className="qr fee-qr" value={session.feeAccount} />
                <Address value={session.feeAccount} />
                <div className="acts under-addr">
                  <CopyButton text={session.feeAccount} label={m.common.copyAddress} />
                </div>
              </div>
            </>
          )}
        </section>
      </Bed>
    </Screen>
  );
}
