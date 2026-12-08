import { useWalletService } from '../../wallet/context';
import type { Balances } from '../../wallet/types';
import { REFRESH_MS, useTiming } from '../../app/timing';
import { useRead, type Read } from '../../app/useRead';

/**
 * Balances, polled while XLM is moving in from the fee account. `live` also
 * reads them again every REFRESH_MS while the page is visible, and when it
 * comes back into view: for screens people watch for money to arrive.
 */
export function useBalances({ live = false }: { live?: boolean } = {}): Read<Balances> {
  const service = useWalletService();
  const { pollMs, refreshMs = REFRESH_MS } = useTiming();
  return useRead(() => service.getBalances(), [service], {
    pollMs: pollMs * 2,
    keepPolling: (b) => b.incoming !== null,
    ...(live ? { refreshMs } : {}),
  });
}
