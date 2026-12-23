// The states of the dev picker, for the tests and the pictures of them.

import { DEV_GROUPS, devEntryId } from '../src/screens/dev/entries';

export const BASE = 'http://localhost:5174';
export const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } } as const;

export const STATES = DEV_GROUPS.flatMap((g) => g.screens.flatMap((s) => s.states.map((e) => devEntryId(s.name, e.label))));

/** In the page: off the dev page, and the screen's title (or a dialog) is up, past any loading. */
export function arrived(): boolean {
  return !location.pathname.startsWith('/dev') && document.querySelector('[data-page-title], [role="dialog"]') !== null;
}
