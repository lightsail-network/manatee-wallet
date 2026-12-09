import { createContext, startTransition, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { WalletService } from './WalletService';
import type { CreationState, WalletSession } from './types';

const ServiceContext = createContext<WalletService | null>(null);

export function useWalletService(): WalletService {
  const service = useContext(ServiceContext);
  if (!service) throw new Error('useWalletService outside WalletProvider');
  return service;
}

/** The wallet service when there is one: pages outside the app (the authorisation page) have none. */
export function useOptionalWalletService(): WalletService | null {
  return useContext(ServiceContext);
}

/** What the router needs to know: who is signed in, and any creation under way. */
export interface WalletState {
  ready: boolean;
  session: WalletSession | null;
  creation: CreationState | null;
  /**
   * Reads session and creation again from the service. `then` runs in the
   * same update, so a navigation lands together with the new state and no
   * guard redirects in between.
   */
  refresh: (then?: () => void) => Promise<void>;
}

const StateContext = createContext<WalletState | null>(null);

export function useWalletState(): WalletState {
  const state = useContext(StateContext);
  if (!state) throw new Error('useWalletState outside WalletProvider');
  return state;
}

/** The signed-in session. Only for screens behind RequireWallet. */
export function useSession(): WalletSession {
  const { session } = useWalletState();
  if (!session) throw new Error('useSession without a session');
  return session;
}

export function WalletProvider({ service, children }: { service: WalletService; children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<{ ready: boolean; session: WalletSession | null; creation: CreationState | null }>({
    ready: false,
    session: null,
    creation: null,
  });

  const refresh = useCallback(
    async (then?: () => void) => {
      const [session, creation] = await Promise.all([service.getSession(), service.getCreation()]);
      // The router navigates in a transition; the new state goes in the
      // same one, so both render together.
      startTransition(() => {
        setSnapshot({ ready: true, session, creation });
        then?.();
      });
    },
    [service],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const state = useMemo<WalletState>(() => ({ ...snapshot, refresh }), [snapshot, refresh]);
  return (
    <ServiceContext.Provider value={service}>
      <StateContext.Provider value={state}>{children}</StateContext.Provider>
    </ServiceContext.Provider>
  );
}
