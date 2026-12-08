import { Link } from 'react-router';
import { Address, BackLink, Bed, CopyButton, Dive, NetworkProblem, QrCode, Screen, Title } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import { useSession } from '../../wallet/context';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useBalances } from '../wallet/useBalances';

/** The G account that pays network fees. Not a place to keep money. */
export function FeeAccount() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const session = useSession();
  const { read, value: balances, retry } = useBalances({ live: true });
  usePage(m.feeAccount.title);
  return (
    <Screen group="settings">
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
          <p className="notice">{m.feeAccount.notice}</p>

          <div className="section">
            <h2>{m.feeAccount.balance}</h2>
            <p className="figure">
              {balances ? fmt(balances.fee) : ' '}
              <small>{m.common.xlm}</small>
            </p>
            {balances && <p className="note">{m.feeAccount.locked(fmt(balances.feeLocked))}</p>}
          </div>

          <div className="section">
            <h2>{m.feeAccount.addHeading}</h2>
            <p className="para">{m.feeAccount.addLine}</p>
            <div className="stack">
              <Link className="btn" to={PATHS.topUp}>
                {m.home.topUp}
              </Link>
            </div>
            <p className="note addr-label">{m.feeAccount.address}</p>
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
