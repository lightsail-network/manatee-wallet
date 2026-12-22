import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { shortAddress } from '../../lib/address';
import { useFormatXlm, useMessages } from '../../i18n';
import { useWalletService } from '../../wallet/context';
import type { TicketOf } from '../../wallet/types';
import { statusPath } from '../../app/paths';

/**
 * A send that was submitted but not settled (the network did not answer):
 * undefined while it is being looked up, null when there is none.
 */
export function usePendingSend(): TicketOf<'send'> | null | undefined {
  const service = useWalletService();
  const [pending, setPending] = useState<TicketOf<'send'> | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    void service.getPendingSubmission('send').then(
      (ticket) => active && setPending(ticket),
      () => active && setPending(null),
    );
    return () => {
      active = false;
    };
  }, [service]);
  return pending;
}

/** It may still land: shown until it is settled, leading back to its status. */
export function PendingSendNotice({ ticket }: { ticket: TicketOf<'send'> }) {
  const m = useMessages();
  const fmt = useFormatXlm();
  return (
    <div className="notice warn" role="status">
      <b>{m.status.notConfirmed}</b>
      {m.status.what(fmt(BigInt(ticket.amount)), ticket.asset?.code ?? m.common.xlm, shortAddress(ticket.to))}
      <br />
      <Link className="btn small" to={statusPath(ticket)}>
        {m.common.tryAgain}
      </Link>
    </div>
  );
}
