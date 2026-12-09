import { createContext, useContext } from 'react';
import { useDevConfirmDelay } from './devState';

/** How often screens poll the wallet. Tests make it short. */
export interface Timing {
  pollMs: number;
  /** How often a live screen (home, the fee account) reads balances again while it is visible. */
  refreshMs?: number;
  /** The wait between creating a wallet's passkey and confirming it. Tests make it 0. */
  confirmAfterCreateMs?: number;
}

/**
 * A hack for 1Password on iOS: asked to confirm a passkey the moment it has
 * saved it, 1Password fails the request, and only a second try (a tap on the
 * panel) works. With a 1 s wait it no longer failed in testing (2026-12-09);
 * 1.5 s to be safe. iCloud Keychain did not need it. Remove once 1Password
 * handles an immediate request.
 */
export const CONFIRM_AFTER_CREATE_MS = 1_500;

/** A live screen's refresh while visible: one request for every balance. */
export const REFRESH_MS = 15_000;

export const TimingContext = createContext<Timing>({ pollMs: 1500 });

export function useTiming(): Timing {
  return useContext(TimingContext);
}

/** The wait between creating a passkey and confirming it: the timing's, or `?confirmDelay=` in development. */
export function useConfirmAfterCreate(): number {
  const { confirmAfterCreateMs = CONFIRM_AFTER_CREATE_MS } = useTiming();
  return useDevConfirmDelay() || confirmAfterCreateMs;
}
