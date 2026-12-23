import { useState } from 'react';
import { Link } from 'react-router';
import { useDevState } from '../../app/devState';
import { useOnce } from '../../app/useOnce';
import { PATHS } from '../../app/paths';
import { AssetName, Checklist, Coin, Sheet, type StepState } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import { XLM_ASSET, type AssetInfo, type HeldAsset } from '../../lib/assets';
import { useWalletService } from '../../wallet/context';
import type { RelayAssetChange, RelayAssetProgress } from '../../wallet/types';
import { FoldedAssets } from './FoldedAssets';

type Panel =
  | { kind: 'list' }
  | { kind: 'confirm'; asset: HeldAsset }
  | { kind: 'low'; asset: AssetInfo }
  | { kind: 'progress'; asset: AssetInfo; change: RelayAssetChange; amount: bigint; moving: boolean; stopped: boolean };

/** Both screens offer the same assets and the same single-tap addition. */
export function RelayAssets({ receive = false, accepted, refresh }: {
  receive?: boolean;
  accepted: HeldAsset[];
  refresh: () => void;
}) {
  const m = useMessages();
  const service = useWalletService();
  const dev = useDevState();
  const [panel, setPanel] = useState<Panel | null>(() => {
    if (dev === 'add') return { kind: 'list' };
    if (dev === 'remove' && accepted[0]) return { kind: 'confirm', asset: accepted[0] };
    return null;
  });
  const [expanded, setExpanded] = useState(dev === 'open');
  const [status, setStatus] = useState('');
  const assets = [{ ...XLM_ASSET, balance: 0n }, ...accepted];
  const choices = service.listedAssets().filter((a) => !assets.some((b) => b.id === a.id));
  const few = assets.length > 4 && !expanded;
  const close = () => setPanel(null);

  async function run(change: RelayAssetChange, asset: AssetInfo, balance = 0n) {
    setStatus('');
    const progress: RelayAssetProgress = (step, amount) => {
      setPanel({ kind: 'progress', asset, change, amount, moving: step === 'move', stopped: false });
    };
    progress(balance > 0n ? 'move' : 'remove', balance);
    const result = await service.changeRelayAsset(asset.id, change, progress);
    if (result === 'low') setPanel({ kind: 'low', asset });
    else if (result === 'stopped') setPanel((p) => p?.kind === 'progress' ? { ...p, stopped: true } : p);
    else {
      setStatus(change === 'add' ? m.relay.added(asset.code) : m.relay.removed(asset.code));
      close();
    }
    refresh();
  }

  // Development: open with an addition or a removal under way.
  useOnce(() => {
    if (dev === 'adding' && choices[0]) void run('add', choices[0]);
    if (dev === 'removing' && accepted[0]) void run('remove', accepted[0], accepted[0].balance);
  });

  const add = choices.length > 0 && (
    <button type="button" className={receive ? 'chip' : 'btn ghost'} aria-haspopup="dialog" onClick={() => setPanel({ kind: 'list' })}>
      {m.relay.add}
    </button>
  );
  const row = (asset: HeldAsset) => (
    <li key={asset.id}>
      <Coin asset={asset} />
      <AssetName asset={asset} />
      {asset.id !== XLM_ASSET.id && (
        <button className="link" type="button" aria-haspopup="dialog" onClick={() => setPanel({ kind: 'confirm', asset })}>
          {m.settings.remove}
        </button>
      )}
    </li>
  );
  return (
    <>
      {receive ? (
        <section className="notice takes" aria-labelledby="takes-h">
          <div className="takes-head"><b id="takes-h">{m.receive.takes}</b>{add}</div>
          <ul>
            {(few ? assets.slice(0, 3) : assets).map((a) => <li key={a.id}><Coin asset={a} size="small" />{a.code}</li>)}
            {few && <li><button type="button" className="link" aria-expanded={false} onClick={() => setExpanded(true)}>{m.home.more(assets.length - 3)}</button></li>}
          </ul>
        </section>
      ) : (
        <div className="section">
          <h2>{m.relay.assets}</h2>
          <p className="note">{m.relay.assetsHint}</p>
          <p className="note">{m.relay.eachLocks}</p>
          <FoldedAssets assets={assets} row={row} className="relay-assets" />
          <p className="status" role="status">{status}</p>
          {add && <div className="stack">{add}</div>}
        </div>
      )}
      <Sheet open={!!panel} onClose={() => {
        if (panel?.kind !== 'progress' || panel.stopped) close();
      }} labelledBy="relay-h" className={panel?.kind === 'list' ? 'relay-sheet tall' : 'relay-sheet'}>
        {panel?.kind === 'list' && (
          <>
            <h2 id="relay-h">{m.relay.add}</h2>
            <p className="hint">{m.relay.addingLocks}</p>
            <ul className="picks" tabIndex={0} aria-labelledby="relay-h">
              {choices.map((a) => (
                <li key={a.id}>
                  <button type="button" className="pick" onClick={() => void run('add', a)}>
                    <Coin asset={a} />
                    <AssetName asset={a} />
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="link close" onClick={close}>{m.common.close}</button>
          </>
        )}
        {panel?.kind === 'low' && (
          <>
            <h2 id="relay-h">{m.relay.low(panel.asset.code)}</h2>
            <p className="lead">{m.relay.locks}</p>
            <div className="stack">
              <Link className="btn" to={PATHS.topUp}>{m.home.topUp}</Link>
              <button type="button" className="link" onClick={close}>{m.common.close}</button>
            </div>
          </>
        )}
        {panel?.kind === 'confirm' && (
          <>
            <h2 id="relay-h">{m.settings.removeTitle(panel.asset.code)}</h2>
            <p className="lead">{m.relay.removeLead(panel.asset.code)}</p>
            <div className="stack">
              <button type="button" className="btn" onClick={() => void run('remove', panel.asset, panel.asset.balance)}>{m.settings.removeWait(panel.asset.code)}</button>
              <button type="button" className="btn ghost" onClick={close}>{m.settings.keepIt}</button>
            </div>
          </>
        )}
        {panel?.kind === 'progress' && <Progress panel={panel} retry={() => void run(panel.change, panel.asset, panel.moving ? panel.amount : 0n)} />}
      </Sheet>
    </>
  );
}

function Progress({ panel, retry }: { panel: Extract<Panel, { kind: 'progress' }>; retry: () => void }) {
  const m = useMessages();
  const fmt = useFormatXlm();
  const { asset: { code }, change, stopped, amount, moving } = panel;
  const title = change === 'add'
    ? (stopped ? m.relay.addStopped(code) : m.relay.adding(code))
    : (stopped ? m.settings.removeStopped(code) : m.settings.removing(code));
  const items: { key: string; label: string; state: StepState }[] = [];
  if (amount > 0n) items.push({ key: 'move', label: m.relay.moveStep(fmt(amount), code), state: moving ? 'now' : 'done' });
  items.push({ key: change, label: change === 'add' ? m.relay.addStep(code) : m.relay.removeStep(code), state: moving ? 'todo' : 'now' });
  return (
    <>
      <h2 id="relay-h">{title}</h2>
      <Checklist items={items} running={!stopped} />
      {stopped && <div className="stack"><button type="button" className="btn" onClick={retry}>{m.common.tryAgain}</button></div>}
    </>
  );
}
