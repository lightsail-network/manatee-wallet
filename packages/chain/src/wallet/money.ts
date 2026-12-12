/**
 * The fee account's money rules.
 *
 * - It keeps what the network locks plus 1.5 XLM.
 * - More than 0.1 XLM above that is moved into the wallet: a token transfer
 *   from the fee account, which is the transaction's source.
 * - What the wallet shows is the spendable balance (balance minus locked).
 * - Below 1 XLM spendable, a top-up from the wallet restores 1.5 XLM.
 */
import { scvAddress, scvI128 } from '@manatee/core';
import type { ChainConfig } from '../config.ts';
import { type AccountAuthorization, type PreparedCall, prepareContractCall } from '../invoke.ts';
import { type ClassicAccount, readClassicAccount } from '../read.ts';
import { type FeePayer, FeeAccountMissingError, externalFeePayer, recordFee } from '../tx.ts';

const XLM = 10_000_000n;

export const FEE_RULES = {
  /** Spendable balance the fee account keeps above what is locked. */
  keepSpendable: (15n * XLM) / 10n,
  /** A classic payment must finish within this window after the wallet transfer. */
  relayWait: 24,
  /** Excess smaller than this stays. */
  moveThreshold: XLM / 10n,
  /** Below this spendable balance, top up. */
  lowSpendable: XLM,
  /** The most a top-up moves when its amount comes from the fee account's state (an RPC's word), not from the caller. */
  topUpMost: 10n * XLM,
  /** What must arrive before a wallet can be created. */
  activationMinimum: 5n * XLM,
} as const;

export interface FeeAccountStatus {
  readonly balance: bigint;
  readonly locked: bigint;
  /** What the wallet shows as the fee balance. */
  readonly spendable: bigint;
  /** `locked + 1.5 XLM`. */
  readonly keep: bigint;
  /** `balance − keep`, may be negative. */
  readonly excess: bigint;
  readonly shouldMoveExcess: boolean;
  readonly needsTopUp: boolean;
  /** What a top-up moves from the wallet to restore `keep`; 0 if none is needed. */
  readonly topUpAmount: bigint;
}

export function feeAccountStatus(account: ClassicAccount): FeeAccountStatus {
  const keep = account.locked + FEE_RULES.keepSpendable;
  const excess = account.balance - keep;
  const needsTopUp = account.spendable < FEE_RULES.lowSpendable;
  return {
    balance: account.balance,
    locked: account.locked,
    spendable: account.spendable,
    keep,
    excess,
    shouldMoveExcess: excess > FEE_RULES.moveThreshold,
    needsTopUp,
    topUpAmount: needsTopUp ? keep - account.balance : 0n,
  };
}

/** A token `transfer(from, to, amount)` call. */
export function transferCall(token: string, from: string, to: string, amount: bigint) {
  return { contract: token, fn: 'transfer', args: [scvAddress(from), scvAddress(to), scvI128(amount)] } as const;
}

/**
 * Moves the fee account's excess into the wallet, leaving exactly `keep`
 * after this transaction's own fee. Returns null when there is nothing to move.
 */
export async function prepareMoveExcess(
  cfg: ChainConfig,
  params: { readonly feePayer: FeePayer; readonly wallet: string; readonly token?: string },
): Promise<PreparedCall | null> {
  const fee = await readClassicAccount(cfg, params.feePayer.address);
  if (fee.state !== 'live') throw new FeeAccountMissingError(params.feePayer.address);
  const status = feeAccountStatus(fee.value);
  if (!status.shouldMoveExcess) return null;
  const token = params.token ?? cfg.nativeToken;
  const prepare = (amount: bigint, payer: FeePayer) =>
    prepareContractCall(cfg, {
      feePayer: payer,
      call: transferCall(token, params.feePayer.address, params.wallet, amount),
      label: 'move-excess',
    });
  // A pass that nobody signs gives this transaction's fee; the amount does not change the resources.
  let cost = recordFee((await prepare(status.excess, externalFeePayer(params.feePayer.address))).record);
  for (let pass = 0; pass < 3; pass++) {
    const amount = status.excess - cost;
    if (amount <= FEE_RULES.moveThreshold) return null;
    const prepared = await prepare(amount, params.feePayer);
    const charged = recordFee(prepared.record);
    // The fee may come out higher the second time: never leave less than `keep`.
    if (charged <= cost) return prepared;
    cost = charged;
  }
  return null;
}

/**
 * Moves money from the wallet to the fee account, signed by the wallet. By
 * default the amount restores `keep` after this transaction's own fee, at
 * most `FEE_RULES.topUpMost` (10 XLM): beyond that it throws before anything
 * is signed. Returns null when no top-up is needed.
 */
export async function prepareTopUp(
  cfg: ChainConfig,
  params: {
    readonly feePayer: FeePayer;
    readonly authorization: AccountAuthorization;
    readonly amount?: bigint;
    readonly token?: string;
    readonly validForLedgers?: number;
  },
): Promise<PreparedCall | null> {
  const prepare = (amount: bigint) =>
    prepareContractCall(cfg, {
      feePayer: params.feePayer,
      call: transferCall(params.token ?? cfg.nativeToken, params.authorization.account, params.feePayer.address, amount),
      authorization: params.authorization,
      ...(params.validForLedgers === undefined ? {} : { validForLedgers: params.validForLedgers }),
      label: 'top-up',
    });
  if (params.amount !== undefined) return params.amount > 0n ? prepare(params.amount) : null;
  const fee = await readClassicAccount(cfg, params.feePayer.address);
  if (fee.state !== 'live') throw new FeeAccountMissingError(params.feePayer.address);
  const status = feeAccountStatus(fee.value);
  if (!status.needsTopUp) return null;
  // Each preparation asks the account to sign once; estimate the fee without signing.
  const estimate = 2n * XLM / 100n;
  const amount = status.topUpAmount + estimate;
  if (amount > FEE_RULES.topUpMost) throw new Error(`the top-up would move ${amount} stroops, more than the ${FEE_RULES.topUpMost} allowed`);
  return prepare(amount);
}
