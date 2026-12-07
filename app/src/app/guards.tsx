import type { ReactNode } from 'react';
import { Navigate } from 'react-router';
import { useWalletState } from '../wallet/context';
import type { CreationStage } from '../wallet/types';
import { creationPath, PATHS } from './paths';

/** Wallet screens: no wallet signed in sends the person to the welcome screen. */
export function RequireWallet({ children }: { children: ReactNode }) {
  const { ready, session } = useWalletState();
  if (!ready) return null;
  if (!session) return <Navigate to={PATHS.welcome} replace />;
  return children;
}

/**
 * Creation screens: each one only at its own stage. An unfinished creation
 * resumes where it is; with none, back to the start.
 */
export function RequireCreation({ stages, children }: { stages: CreationStage[]; children: ReactNode }) {
  const { ready, session, creation } = useWalletState();
  if (!ready) return null;
  if (creation && stages.includes(creation.stage)) return children;
  if (creation) return <Navigate to={creationPath(creation.stage)} replace />;
  return <Navigate to={session ? PATHS.home : PATHS.welcome} replace />;
}

/** "/": home when signed in, else the creation under way, else welcome. */
export function StartRedirect() {
  const { ready, session, creation } = useWalletState();
  if (!ready) return null;
  if (session) return <Navigate to={PATHS.home} replace />;
  if (creation) return <Navigate to={creationPath(creation.stage)} replace />;
  return <Navigate to={PATHS.welcome} replace />;
}
