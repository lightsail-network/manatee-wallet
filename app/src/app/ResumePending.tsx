import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { useWalletService, useWalletState } from '../wallet/context';
import { PATHS } from './paths';

/**
 * On load or after signing in, takes the person to anything left unfinished: a submitted send or
 * top-up (its status view), or an account change (its steps). Once per load.
 */
export function ResumePending() {
  const { ready, session } = useWalletState();
  const service = useWalletService();
  const navigate = useNavigate();
  const checked = useRef(false);

  useEffect(() => {
    // Once a session exists: on load, or right after signing in (the real
    // wallet's session does not survive a reload, its stored work does).
    if (!ready || !session || checked.current) return;
    checked.current = true;
    void (async () => {
      const submission = await service.getPendingSubmission();
      if (submission?.kind === 'send') return navigate(PATHS.status, { replace: true });
      if (submission?.kind === 'top-up') return navigate(PATHS.topUp, { replace: true });
      const operation = await service.getPendingOperation();
      switch (operation?.kind) {
        case 'add-passkey':
          return navigate(PATHS.addPasskey, { replace: true });
        case 'remove-passkey':
          return navigate(PATHS.settings, { replace: true });
        case 'replace-recovery-code':
          return navigate(PATHS.replaceRecovery, { replace: true });
        case 'protection':
          return navigate(PATHS.protection(operation.passkeyId, operation.change), { replace: true, state: { step1Done: true } });
        case 'fee-account':
        case undefined:
          // A fee account change is finished at sign-in.
          return undefined;
      }
    })();
  }, [ready, session, service, navigate]);

  return null;
}
