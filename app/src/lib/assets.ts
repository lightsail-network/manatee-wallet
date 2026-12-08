// Assets as the screens show them: XLM, then the network's listed assets.
// Every listed asset is a classic Stellar asset with 7 decimals, like XLM, so
// amounts are stroops and lib/amount formats and parses them all.

import { byOrder } from '@manatee/chain';
import type { Stroops } from './amount';

export interface AssetInfo {
  /** The asset's token contract; NATIVE for XLM. */
  id: string;
  code: string;
  /** The issuer's home domain; "Stellar" for XLM. */
  domain: string;
  /** A file in public/coins, or null for none (the code's first letter instead). */
  icon: string | null;
}

export interface HeldAsset extends AssetInfo {
  balance: Stroops;
}

export const NATIVE = 'native';

export const XLM_ASSET: AssetInfo = { id: NATIVE, code: 'XLM', domain: 'Stellar', icon: 'XLM.png' };

/** How many held assets home shows before folding the rest. */
export const HOME_SHOWN = 3;

/** The first `shown`, and the rest behind the fold. */
export function foldAssets<T>(assets: readonly T[], shown = HOME_SHOWN): { shown: T[]; folded: T[] } {
  return { shown: assets.slice(0, shown), folded: assets.slice(shown) };
}

/** An asset the network lists, as the configuration has it. */
export interface Listed {
  code: string;
  domain: string;
  order: number;
  contract: string;
  icon: string | null;
}

export function assetInfo(a: Listed): AssetInfo {
  return { id: a.contract, code: a.code, domain: a.domain, icon: a.icon };
}

/** The listed assets held, with a balance above zero, in the wallet's order (XLM comes before them all). */
export function heldAssets(listed: readonly Listed[], balanceOf: (contract: string) => Stroops): HeldAsset[] {
  return byOrder(listed)
    .map((a) => ({ ...assetInfo(a), balance: balanceOf(a.contract) }))
    .filter((a) => a.balance > 0n);
}

/**
 * The letter fallback's colour, from the code: a hue from a small hash, at a
 * saturation and lightness that keep a white letter readable. The same code
 * always gets the same colour.
 */
export function fallbackColour(code: string): string {
  let h = 0;
  for (const c of code) h = (Math.imul(h, 31) + (c.codePointAt(0) ?? 0)) >>> 0;
  return `hsl(${h % 360} 45% 34%)`;
}

/** Where a bundled icon is served from. */
export function iconUrl(icon: string): string {
  return `${import.meta.env.BASE_URL}coins/${icon}`;
}
