// How much a top-up moves from the wallet to the fee account: the wallet's
// own page and the authorisation page both go by this.

import { keptSpendable, type ClassicAccount } from '@manatee/chain';
import type { NetworkConfig } from '../config/networks';
import type { Stroops } from '../lib/amount';
import type { FeeNeed, TopUpQuote } from './types';

/**
 * The top-up as its page shows it, from both balances as they were read: it
 * brings the fee account to what it keeps spendable, over what
 * the transaction it is for needs. When the wallet cannot cover that, nothing
 * moves, and what is missing has to come from outside.
 */
export function topUpQuote(
  { feeRules }: Pick<NetworkConfig, 'feeRules'>,
  p: { feeAccount: Pick<ClassicAccount, 'balance' | 'locked' | 'spendable' | 'keepSpendable'>; wallet: Stroops; need: FeeNeed | null },
): TopUpQuote {
  const { balance, locked, spendable } = p.feeAccount;
  const { topUpFee } = feeRules;
  const need = p.need ? p.need.fee + p.need.locks : 0n;
  // Where more is locked than there is, that is missing too.
  const missing = need + keptSpendable(feeRules, p.feeAccount) - (balance - locked);
  const shortBy = missing > 0n ? missing : 0n;
  // The top-up is a transaction the fee account pays for: with less than that, it cannot run at all.
  const possible = shortBy > 0n && spendable >= topUpFee && shortBy + topUpFee <= p.wallet;
  const move = possible ? shortBy + topUpFee : 0n;
  return {
    move,
    shortBy,
    forFee: p.need && p.need.fee > spendable ? p.need.fee : null,
    feeNow: spendable,
    feeAfter: possible ? spendable + shortBy : spendable,
    walletNow: p.wallet,
    walletAfter: p.wallet - move,
  };
}
