import { useState } from 'react';
import { Address, AssetName, BackLink, Bubbles, Coin, CopyButton, QrCode, Screen, Sea, Sheet, Shore, Title } from '../../design/components';
import { RelaySwitch } from './RelaySwitch';
import { incomingAssets, useBalances } from './useBalances';
import { RelayAssets } from './RelayAssets';
import { useFormatXlm, useMessages } from '../../i18n';
import { useSession, useWalletService } from '../../wallet/context';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';

/** Both addresses come from the session and are available even if a balance read fails. */
export function Receive() {
  const m = useMessages();
  const session = useSession();
  const service = useWalletService();
  // Development: ?state=list opens the supported list.
  const dev = useDevState();
  const [listOpen, setListOpen] = useState(dev === 'list');
  const [relay, setRelay] = useState(dev === 'relay' || dev === 'add' || dev === 'open');
  const address = relay ? session.feeAccount : session.address;
  usePage(m.receive.title);
  return (
    <Screen group="wallet" wide>
      <Shore>
        <BackLink to={PATHS.home} label={m.common.home} />
      </Shore>
      <Sea>
        <Title>{m.receive.title}</Title>
        <RelaySwitch label={m.receive.relay} details={m.receive.relayInfo} about={m.receive.aboutSwitch}
          checked={relay} onPress={() => setRelay(!relay)} />

        <section className="wallet-card" aria-labelledby="wallet-h">
          <h2 id="wallet-h">{relay ? m.activate.feeAddressLabel : m.receive.walletAddress}</h2>
          <QrCode value={address} />
          <Address value={address} ends />
          <CopyButton key={address} className="btn" text={address} label={relay ? m.common.copyAddress : m.common.copyWalletAddress} />
        </section>

        {relay ? <RelayReceipts /> : (
          <div className="foot">
            <p>
              {m.receive.receives((label) => (
                <button className="link" type="button" onClick={() => setListOpen(true)}>
                  {label}
                </button>
              ))}
            </p>
          </div>
        )}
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

function RelayReceipts() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const { read, value: balances, retry } = useBalances({ live: true, dropOnFailure: true });
  if (read.state === 'unavailable') {
    return (
      <div className="notice">
        <b>{m.relay.unknown}</b>
        {m.relay.onlyXlm}<br />
        <button type="button" className="btn small" onClick={retry}>{m.common.tryAgain}</button>
      </div>
    );
  }
  return (
    <>
      {incomingAssets(balances).map(({ id, balance, code }) => (
        <p className="incoming" role="status" key={id}>
          <Bubbles /><span>{m.receive.arrived(fmt(balance), code)}</span>
        </p>
      ))}
      {balances && <RelayAssets receive accepted={balances.feeAssets} refresh={retry} />}
    </>
  );
}
