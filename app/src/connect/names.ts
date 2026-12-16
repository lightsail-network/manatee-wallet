// The arguments' names of a call as it is, from its contract's own interface
// description (SEP-48), or a Stellar Asset Contract's built-in one. A name
// is only a label the contract wrote: the number, the type and the value
// still come from the call. A call is named in full or not at all; any
// doubt, failure or delay leaves it by position, with nothing said.
//
//   matchNames        the names, when the description fits the call (pure)
//   argumentNamesOf   looked up, at most NAMES_LOOKUP_MS, never failing

import type { ContractFunctions } from '@manatee/chain';
import { type CallView, TYPE } from './describe';
import { STELLAR_ASSET_FUNCTIONS } from './token';

/** How long the ledger is given to describe a contract; its calls stay by position after that. */
export const NAMES_LOOKUP_MS = 4_000;

/** A name the page shows: 1 to 30 letters, digits and underscores. */
const NAME = /^[A-Za-z0-9_]{1,30}$/;

/**
 * The names of a call's arguments, in order, when its function is described
 * with as many arguments, each of a type its value fits and each with a
 * plain name; null otherwise.
 */
export function matchNames(functions: ContractFunctions, call: CallView): readonly string[] | null {
  const inputs = functions.get(call.fn);
  if (!inputs || inputs.length !== call.args.length) return null;
  const fits = inputs.every((input, i) => {
    const type = call.args[i]?.type;
    return NAME.test(input.name) && (input.accepts === 'any' || input.accepts.some((t) => TYPE[t] === type));
  });
  return fits ? inputs.map((input) => input.name) : null;
}

/**
 * The names of a call's arguments, its contract described by `read` (at most
 * `timeoutMs`). Null for anything not matched, and for any failure: it never
 * rejects.
 */
export async function argumentNamesOf(
  call: CallView,
  read: (contract: string) => Promise<ContractFunctions | 'stellar-asset' | null>,
  timeoutMs = NAMES_LOOKUP_MS,
): Promise<readonly string[] | null> {
  const functions = await orNull(() => read(call.contract), timeoutMs);
  if (functions === null) return null;
  return matchNames(functions === 'stellar-asset' ? STELLAR_ASSET_FUNCTIONS : functions, call);
}

/** What `read` gives within `timeoutMs`; null after that, and for any failure. */
export async function orNull<T>(read: () => Promise<T | null>, timeoutMs = NAMES_LOOKUP_MS): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
