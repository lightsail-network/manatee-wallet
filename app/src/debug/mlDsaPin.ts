// A developer switch for measuring: ?mldsa=44, 65 or 87 pins the parameter
// set of a new ML-DSA passkey for this tab. The password manager is then
// asked for that one COSE algorithm alone (no list, no P-256), so one that
// cannot make it fails visibly and the screens fall back to P-256 as usual.
// Any other value clears it. Ships in every build and changes nothing while
// unset.

import { COSE_ALGORITHM, PASSKEY_ALGORITHMS_OFFERED, type MlDsaParam } from '@manatee/core';

const STORAGE_KEY = 'manatee-mldsa';

let pinned: MlDsaParam | null = null;

/** '44', '65' or '87' as its parameter set; anything else is none. */
export function mlDsaParamOf(value: string | null): MlDsaParam | null {
  return value === '44' || value === '65' || value === '87' ? `ML-DSA-${value}` : null;
}

/** Reads ?mldsa=… into this tab's session, and takes it out of the address. */
export function initMlDsaPinFromUrl(): void {
  try {
    pinned = mlDsaParamOf(sessionStorage.getItem(STORAGE_KEY));
  } catch {
    pinned = null;
  }
  if (typeof location === 'undefined') return;
  const url = new URL(location.href);
  if (!url.searchParams.has('mldsa')) return;
  setMlDsaPin(mlDsaParamOf(url.searchParams.get('mldsa')));
  url.searchParams.delete('mldsa');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}

export function setMlDsaPin(param: MlDsaParam | null): void {
  pinned = param;
  try {
    if (param) sessionStorage.setItem(STORAGE_KEY, param.slice('ML-DSA-'.length));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage refused (or none, as in Node): pinned for this page only.
  }
}

/** The pinned parameter set, or null. */
export function mlDsaPin(): MlDsaParam | null {
  return pinned;
}

/** The COSE list a new ML-DSA passkey is asked with: the pinned algorithm alone, else the whole list. */
export function mlDsaAlgorithmsOffered(): readonly number[] {
  return pinned ? [COSE_ALGORITHM[pinned]] : PASSKEY_ALGORITHMS_OFFERED.withMlDsa;
}
