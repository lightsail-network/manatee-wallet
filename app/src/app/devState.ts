import { useSearchParams } from 'react-router';

/**
 * Development only: `?state=…` opens a screen in one of its states. Always
 * null in a production build.
 */
export function useDevState(): string | null {
  const [params] = useSearchParams();
  return import.meta.env.DEV ? params.get('state') : null;
}
