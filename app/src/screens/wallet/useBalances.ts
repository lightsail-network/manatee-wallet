import { useWalletService } from '../../wallet/context';
import type { Balances } from '../../wallet/types';
import { useTiming } from '../../app/timing';
import { useRead, type Read } from '../../app/useRead';

/** Balances, polled while XLM is moving in from the fee account. */
export function useBalances(): Read<Balances> {
  const service = useWalletService();
  const { pollMs } = useTiming();
  return useRead(() => service.getBalances(), [service], { pollMs: pollMs * 2, keepPolling: (b) => b.incoming !== null });
}
