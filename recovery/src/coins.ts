/**
 * The coin icons inside this file, by the file names the asset lists use:
 * the build puts every listed asset's icon here as a data URI (nothing is
 * fetched). Outside the build (tests) there are none, and coins fall back
 * to the code's first letter, as in the wallet.
 */
declare const __COINS__: Readonly<Record<string, string>> | undefined;

export const COIN_ICONS: Readonly<Record<string, string>> = typeof __COINS__ === 'undefined' ? {} : __COINS__;
