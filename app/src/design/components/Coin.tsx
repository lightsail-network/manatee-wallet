import { useState, type CSSProperties } from 'react';
import { fallbackColour, iconUrl } from '../../lib/assets';
import { cx } from './cx';

/**
 * An asset's mark: its bundled icon, round-cropped, or, without one (or when
 * the file does not load), a circle with the code's first letter in a colour
 * derived from the code. Decorative: the code is always written beside it.
 */
export function Coin({ asset, size }: { asset: { code: string; icon: string | null }; size?: 'small' | 'big' }) {
  const [failed, setFailed] = useState<string | null>(null);
  const icon = asset.icon !== null && failed !== asset.icon ? asset.icon : null;
  const style = icon === null ? ({ '--c': fallbackColour(asset.code) } as CSSProperties) : undefined;
  return (
    <span className={cx('coin', size)} aria-hidden="true" style={style}>
      {icon !== null ? <img src={iconUrl(icon)} alt="" onError={() => setFailed(icon)} /> : [...asset.code][0]?.toUpperCase()}
    </span>
  );
}

/** The code over the issuer's domain; the code alone without one. */
export function AssetName({ asset }: { asset: { code: string; domain: string } }) {
  return (
    <span className="asset-name">
      <b>{asset.code}</b>
      {asset.domain && <span>{asset.domain}</span>}
    </span>
  );
}

export function ChevronDown() {
  return (
    <svg className="down" viewBox="0 0 14 8" aria-hidden="true">
      <path d="M1.500 1.500 7 6.500l5.500-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
