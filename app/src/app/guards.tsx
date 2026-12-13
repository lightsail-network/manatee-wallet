import { Navigate, Outlet } from 'react-router';
import { useWalletState } from '../wallet/context';
import type { CreationStage } from '../wallet/types';
import { creationPath, PATHS } from './paths';

/** Send signed-out visitors to the welcome screen. */
export function RequireWallet() {
  const { ready, session } = useWalletState();
  if (!ready) return null;
  if (!session) return <Navigate to={PATHS.welcome} replace />;
  return <Outlet />;
}

/**
 * Creation screens: each one only at its own stage. An unfinished creation
 * resumes where it is; with none, back to the start.
 */
export function RequireCreation({ stages }: { stages: CreationStage[] }) {
  const { ready, session, creation } = useWalletState();
  if (!ready) return null;
  if (creation && stages.includes(creation.stage)) return <Outlet />;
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
