import { useWalletService } from '../../wallet/context';
import { XLM_ASSET, type HeldAsset } from '../../lib/assets';
import type { Balances } from '../../wallet/types';
import { REFRESH_MS, useTiming } from '../../app/timing';
import { useRead, type Read } from '../../app/useRead';

/**
 * Balances, polled while money is moving in from the Relay account. `live` also
 * reads them again every REFRESH_MS while the page is visible, and when it
 * comes back into view: for screens people watch for money to arrive.
 */
export function useBalances({ live = false, dropOnFailure = false }: { live?: boolean; dropOnFailure?: boolean } = {}): Read<Balances> {
  const service = useWalletService();
  const { pollMs, refreshMs = REFRESH_MS } = useTiming();
  return useRead(() => service.getBalances(), [service], {
    pollMs: pollMs * 2,
    dropOnFailure,
    keepPolling: (b) => incomingAssets(b).length > 0,
    ...(live ? { refreshMs } : {}),
  });
}

export function incomingAssets(balances: Balances | null): HeldAsset[] {
  if (!balances) return [];
  const incoming = balances.feeAssets.filter((a) => a.balance > 0n);
  if (balances.incoming !== null) incoming.unshift({ ...XLM_ASSET, balance: balances.incoming });
  return incoming;
}
