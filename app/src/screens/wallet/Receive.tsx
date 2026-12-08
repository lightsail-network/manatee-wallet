import { useState } from 'react';
import { Address, AssetName, BackLink, Coin, CopyButton, QrCode, Screen, Sea, Sheet, Shore, Title } from '../../design/components';
import { useMessages } from '../../i18n';
import { useSession, useWalletService } from '../../wallet/context';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';

/** Only the wallet address (C…). The fee account is not a deposit address. */
export function Receive() {
  const m = useMessages();
  const session = useSession();
  const service = useWalletService();
  // Development: ?state=list opens the supported list.
  const [listOpen, setListOpen] = useState(useDevState() === 'list');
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

        <div className="foot">
          <p>
            {m.receive.receives((label) => (
              <button className="link" type="button" onClick={() => setListOpen(true)}>
                {label}
              </button>
            ))}
          </p>
        </div>
      </Sea>

      <Sheet open={listOpen} onClose={() => setListOpen(false)} labelledBy="supported-h" className="tall">
        <h2 id="supported-h">{m.receive.supported}</h2>
        {/* It scrolls: focusable, so the keyboard can scroll it too. */}
        <ul className="supported" tabIndex={0} aria-labelledby="supported-h">
          {service.listedAssets().map((a) => (
            <li key={a.id}>
              <Coin asset={a} size="small" />
              <AssetName asset={a} />
            </li>
          ))}
        </ul>
        <button className="link close" type="button" onClick={() => setListOpen(false)}>
          {m.common.close}
        </button>
      </Sheet>
    </Screen>
  );
}
