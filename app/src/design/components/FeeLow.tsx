import { useFormatXlm, useMessages } from '../../i18n';
import type { Stroops } from '../../lib/amount';

/**
 * The fee balance does not cover a transaction: its fee, and what the balance
 * has. `fee`: null when it is not the fee that is not covered; `inRow`: a row
 * above shows it already.
 */
export function FeeLow({ fee, has, inRow = false }: { fee: Stroops | null; has: Stroops; inRow?: boolean }) {
  const m = useMessages();
  const fmt = useFormatXlm();
  const balance = fmt(has, { maxDecimals: 2 });
  return (
    <p className="notice warn">
      <b>{m.connect.feeLow}</b>
      {fee !== null && (inRow ? m.topUp.has(balance) : m.topUp.feeAndHas(fmt(fee), balance))}
    </p>
  );
}
