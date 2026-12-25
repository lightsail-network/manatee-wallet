// A developer switch for choosing a wallet's address: #deploykey= followed by
// 64 hex digits gives the one-time deploy key of the next wallet created in
// this tab, so its address is the one that key was searched for. The address
// shows in the new passkey's name before anything is confirmed.
//
// The key is a secret until that wallet is deployed: whoever has it can deploy
// another wallet at its address first. So it is read from the address's
// fragment, which no server is sent, taken out of the address at once, and
// kept in memory only: a reload forgets it, and so does storing the wallet it
// was used for. Make it on your own machine. Ships in every build and changes
// nothing while unset.

import { hexToBytes, wipe } from '@manatee/core';

const NAME = 'deploykey';

let seed: Uint8Array | null = null;

/** 64 hex digits as the key's 32 bytes; anything else is none. */
export function deployKeyOf(value: string | null): Uint8Array | null {
  return value !== null && /^[0-9a-fA-F]{64}$/.test(value) ? hexToBytes(value.toLowerCase()) : null;
}

/** Reads #deploykey=… and takes it out of the address. */
export function initDeployKeyFromUrl(): void {
  if (typeof location === 'undefined') return;
  const fragment = new URLSearchParams(location.hash.slice(1));
  if (!fragment.has(NAME)) return;
  setDeployKey(deployKeyOf(fragment.get(NAME)));
  fragment.delete(NAME);
  const rest = fragment.toString();
  history.replaceState(history.state, '', location.pathname + location.search + (rest ? `#${rest}` : ''));
}

/** Takes a copy of the key, or none; the one before is wiped. */
export function setDeployKey(key: Uint8Array | null): void {
  if (seed) wipe(seed);
  seed = key ? key.slice() : null;
}

/** A copy of the supplied key, for the caller to wipe; null when none was supplied. */
export function suppliedDeployKey(): Uint8Array | null {
  return seed ? seed.slice() : null;
}

/** Its wallet is stored, or its address is taken: it is not used again. */
export function forgetDeployKey(): void {
  setDeployKey(null);
}
