import { useNavigate } from 'react-router';
import { useWalletService, useWalletState } from '../../wallet/context';
import type { PendingOperation, SignInOutcome } from '../../wallet/types';
import { isNetworkUnavailable } from '../../wallet/errors';
import { PATHS } from '../../app/paths';

/** What the sign-in screen shows after a sign-in that did not open the wallet. */
export type SignInShown =
  | { kind: 'unavailable' }
  /** Signed in, with a fee account change cut off earlier still to finish. */
  | { kind: 'finish' }
  | Exclude<SignInOutcome, { kind: 'signed-in' | 'cancelled' | 'protection-half-done' }>;

export type SignInNext = { kind: 'cancelled' } | { kind: 'gone' } | SignInShown;

/**
 * Sign in with a passkey. Call the returned function straight
 * from a tap: the passkey prompt starts before anything is awaited. A
 * sign-in that opens the wallet goes home; so does a half-done protection
 * switch, to its own screen. Anything else is returned for the sign-in
 * screen to show.
 */
export function useSignIn(): (resume: boolean) => Promise<SignInNext> {
  const service = useWalletService();
  const { refresh } = useWalletState();
  const navigate = useNavigate();
  return async (resume) => {
    let outcome: SignInOutcome;
    try {
      outcome = await service.signIn({ credential: resume ? 'pending-creation' : 'any' });
    } catch (error) {
      if (!isNetworkUnavailable(error)) throw error;
      return { kind: 'unavailable' };
    }
    if (outcome.kind === 'protection-half-done') {
      // A post-quantum switch stopped after step 1: finish it or undo it.
      const { passkeyId, change } = outcome;
      await refresh(() => navigate(PATHS.protection(passkeyId, change), { state: { step1Done: true } }));
      return { kind: 'gone' };
    }
    if (outcome.kind === 'signed-in') {
      if (await pendingFeeAccountChange(service)) return { kind: 'finish' };
      await refresh(() => navigate(PATHS.home));
      return { kind: 'gone' };
    }
    return outcome;
  };
}

/** A fee account change cut off earlier, finished on the way in. */
export async function pendingFeeAccountChange(service: ReturnType<typeof useWalletService>): Promise<PendingOperation<'fee-account'> | null> {
  const pending = await service.getPendingOperation();
  return pending?.kind === 'fee-account' ? pending.operation : null;
}
