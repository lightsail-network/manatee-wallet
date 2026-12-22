import { AssetName, Coin, Sheet } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import type { HeldAsset } from '../../lib/assets';

/** The sheet an asset is chosen from, each with its balance. */
export function AssetSheet({ open, onClose, title, assets, current, onPick }: {
  open: boolean;
  onClose: () => void;
  title: string;
  assets: readonly HeldAsset[];
  /** The id of the one chosen now. */
  current: string;
  onPick: (id: string) => void;
}) {
  const m = useMessages();
  const fmt = useFormatXlm();
  return (
    <Sheet open={open} onClose={onClose} labelledBy="pick-h" className="tall">
      <h2 id="pick-h">{title}</h2>
      <ul className="picks">
        {assets.map((a) => (
          <li key={a.id}>
            <button className="pick" type="button" aria-current={a.id === current || undefined} onClick={() => onPick(a.id)}>
              <Coin asset={a} />
              <AssetName asset={a} />
              <span className="bal">{fmt(a.balance)}</span>
            </button>
          </li>
        ))}
      </ul>
      <button className="link close" type="button" onClick={onClose}>
        {m.common.close}
      </button>
    </Sheet>
  );
}
