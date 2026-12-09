import type { NetworkId } from '../config/networks';

/**
 * Development only: the recovery code step can be skipped, so a test wallet
 * is made without writing 24 words down. The words are still made, put on
 * chain and checked; only the typing is skipped, by filling in the asked words.
 * Never in a release build (`import.meta.env.DEV` is false there, and the
 * bundle check refuses SKIP_LABEL), and never on mainnet.
 */
export function canSkipRecoveryWords(network: NetworkId, development: boolean = import.meta.env.DEV): boolean {
  return development && network !== 'mainnet';
}

/** The skip button's text: development only, so in English and not translated. The bundle check looks for it. */
export const SKIP_LABEL = import.meta.env.DEV ? 'Skip the words (development only)' : '';
