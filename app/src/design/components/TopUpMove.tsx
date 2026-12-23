import { useFormatXlm, useMessages } from '../../i18n';
import type { TopUpQuote } from '../../wallet/types';

/** What a top-up moves, and both balances before and after it. */
export function TopUpMove({ quote }: { quote: TopUpQuote }) {
  const m = useMessages();
  const fmt = useFormatXlm();
  return (
    <div className="topup-move">
      <div className="line">
        <span>{m.topUp.move}</span>
        <b>{m.common.amountXlm(fmt(quote.move))}</b>
      </div>
      <div className="line">
        <span>{m.topUp.feeBalance}</span>
        <b>
          {m.topUp.now(fmt(quote.feeNow))}
          <small>{m.topUp.after(fmt(quote.feeAfter))}</small>
        </b>
      </div>
      <div className="line">
        <span>{m.topUp.wallet}</span>
        <b>
          {m.topUp.now(fmt(quote.walletNow))}
          <small>{m.topUp.after(fmt(quote.walletAfter))}</small>
        </b>
      </div>
    </div>
  );
}
