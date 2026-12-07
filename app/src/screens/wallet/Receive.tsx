import { Link } from 'react-router';
import { Address, BackLink, CopyButton, QrCode, Screen, Sea, Shore, Title } from '../../design/components';
import { useMessages } from '../../i18n';
import { useSession } from '../../wallet/context';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';

/** Only the wallet address (C…). The fee account is not a deposit address. */
export function Receive() {
  const m = useMessages();
  const session = useSession();
  usePage(m.receive.title);
  return (
    <Screen group="wallet" wide>
      <Shore>
        <BackLink to={PATHS.home} label={m.common.home} />
      </Shore>
      <Sea>
        <Title>{m.receive.title}</Title>
        <p className="lead">{m.receive.lead}</p>

        <section className="wallet-card" aria-labelledby="wallet-h">
          <h2 id="wallet-h">{m.receive.walletAddress}</h2>
          <QrCode value={session.address} />
          <Address value={session.address} />
          <CopyButton className="btn" text={session.address} label={m.common.copyWalletAddress} />
        </section>

        <p className="hint fallback">{m.receive.fallback((label) => <Link to={PATHS.feeAccount}>{label}</Link>)}</p>

        <div className="foot">
          <p>{m.receive.onlyXlm}</p>
        </div>
      </Sea>
    </Screen>
  );
}
