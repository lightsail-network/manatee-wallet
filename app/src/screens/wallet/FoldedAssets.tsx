import { useState, type ReactNode } from 'react';
import { useDevState } from '../../app/devState';
import { ChevronDown, Coin, cx } from '../../design/components';
import { useMessages } from '../../i18n';
import { foldAssets, type AssetInfo } from '../../lib/assets';

/** Three rows, then a toggle with a preview of the next three assets. */
export function FoldedAssets<T extends AssetInfo>({ assets, row, className }: {
  assets: T[];
  row: (asset: T) => ReactNode;
  className: string;
}) {
  const m = useMessages();
  const [open, setOpen] = useState(useDevState() === 'open');
  const { shown, folded } = foldAssets(assets);
  return (
    <>
      <ul className={className}>{shown.map(row)}</ul>
      {folded.length > 0 && (
        <>
          {/* Closed, the folded rows are out of the tab order and the accessibility tree. */}
          <div className={cx('fold', open && 'open')} id="assets-more" inert={!open}>
            <div>
              <ul className={className}>{folded.map(row)}</ul>
            </div>
          </div>
          <button className="fold-toggle" type="button" aria-expanded={open} aria-controls="assets-more" onClick={() => setOpen(!open)}>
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
    </>
  );
}
