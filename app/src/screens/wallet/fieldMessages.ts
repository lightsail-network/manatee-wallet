import { paymentMemoError } from '@manatee/chain';
import type { DestinationCheck } from '../../lib/address';
import type { Messages } from '../../i18n';

// What the address and memo fields say, on Send and where a contact is saved.

/** What is wrong with the address, once it is worth saying; nothing is said about one that is right. */
export function destinationError(m: Messages, check: DestinationCheck, showErrors: boolean): string | null {
  if (check.ok || check.reason === 'empty' || !showErrors) return null;
  const errors = m.send.errors.to;
  if (check.reason === 'too-short' || check.reason === 'too-long') return errors[check.reason](check.length, check.expected);
  return errors[check.reason];
}

export function memoMessage(m: Messages, memo: string, required: boolean): string | null {
  const messages = m.send.errors.memo;
  if (required && !memo.trim()) return messages.required;
  const error = paymentMemoError(memo);
  if (!error) return null;
  if (error.reason === 'id-too-large') return messages['id-too-large'];
  // Count whole characters, including emoji made of multiple code points.
  if (typeof Intl.Segmenter === 'undefined') return messages['too-long'](Array.from(memo.slice(0, error.end)).length);
  let limit = 0;
  for (const { index, segment } of new Intl.Segmenter().segment(memo)) {
    if (index + segment.length > error.end) break;
    limit++;
  }
  return messages['too-long'](limit);
}
