import { useSearchParams } from 'react-router';

/**
 * Development only: `?state=…` opens a screen in one of its states. Always
 * null in a production build.
 */
export function useDevState(): string | null {
  const [params] = useSearchParams();
  return import.meta.env.DEV ? params.get('state') : null;
}

/**
 * Development only: `?confirmDelay=1500` waits that many milliseconds (at most
 * 10 s) between creating a passkey and asking to confirm it, instead of
 * CONFIRM_AFTER_CREATE_MS. 0 (no override) in a production build.
 */
export function useDevConfirmDelay(): number {
  const [params] = useSearchParams();
  if (!import.meta.env.DEV) return 0;
  const ms = Number(params.get('confirmDelay'));
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 10_000) : 0;
}
