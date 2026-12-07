import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router';
import { useWalletService } from '../wallet/context';

/**
 * Leaving a screen while a passkey is being asked for cancels the ceremony.
 * Render it before <Routes>: sibling effects run in order, so this runs
 * before a new screen starts its own ceremony.
 */
export function CancelPasskeyOnLeave() {
  const { pathname } = useLocation();
  const { passkeyPrompt } = useWalletService();
  const previous = useRef(pathname);
  useEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;
    passkeyPrompt.cancel();
  }, [pathname, passkeyPrompt]);
  return null;
}
