/**
 * Sending from the wallet to `G…`, `M…`, `C…` or `W…`.
 *
 * The cases the network would refuse are told apart before anything is
 * signed where that is possible: an invalid destination, a non-positive
 * amount, too little balance, and XLM to a `G…` (or `M…`) account that does
 * not exist yet with less than 1 XLM (the minimum to create it).
 */
import { type Destination, classifyDestination } from '@manatee/core';
import type { ChainConfig } from '../config.ts';
import { type AccountAuthorization, type PreparedCall, prepareContractCall } from '../invoke.ts';
import { readClassicAccount, readContract, readTokenBalance } from '../read.ts';
import type { FeePayer } from '../tx.ts';
import { transferCall } from './money.ts';

/** What a new classic account must receive to exist: 1 XLM. */
export const NEW_ACCOUNT_MINIMUM = 10_000_000n;

export type SendProblem =
  | 'invalid-destination'
  | 'non-positive-amount'
  | 'to-self'
  | 'insufficient-balance'
  /** XLM to a `G…`/`M…` account that does not exist, less than 1 XLM. */
  | 'new-account-minimum';

export interface SendCheck {
  readonly destination: Destination;
  /** Whether the destination's classic account exists (null for contracts and non-native tokens). */
  readonly destinationExists: boolean | null;
  readonly balance: bigint;
  readonly problems: readonly SendProblem[];
  /** For `C…`/`W…` destinations: ask the user to confirm that contract can handle the asset. */
  readonly contractDestination: boolean;
  /**
   * For `C…`/`W…` destinations: whether a contract exists there (null for
   * other destinations). A token sent to an address with no contract is
   * lost; ask for a confirmation that says so.
   */
  readonly contractExists: boolean | null;
}

/** Everything that can be checked before signing. */
export async function checkSend(
  cfg: ChainConfig,
  params: { readonly from: string; readonly to: string; readonly amount: bigint; readonly token?: string },
): Promise<SendCheck> {
  const token = params.token ?? cfg.nativeToken;
  const destination = classifyDestination(params.to);
  const problems: SendProblem[] = [];
  if (destination.kind === 'invalid') problems.push('invalid-destination');
  if (params.amount <= 0n) problems.push('non-positive-amount');
  if (destination.kind !== 'invalid') {
    const base = destination.kind === 'M' || destination.kind === 'W' ? destination.base : destination.address;
    if (base === params.from) problems.push('to-self');
  }
  const balance = await readTokenBalance(cfg, token, params.from);
  if (balance < params.amount) problems.push('insufficient-balance');
  let destinationExists: boolean | null = null;
  if ((destination.kind === 'G' || destination.kind === 'M') && token === cfg.nativeToken) {
    const base = destination.kind === 'M' ? destination.base : destination.address;
    destinationExists = (await readClassicAccount(cfg, base)).state !== 'missing';
    if (!destinationExists && params.amount < NEW_ACCOUNT_MINIMUM) problems.push('new-account-minimum');
  }
  let contractExists: boolean | null = null;
  if (destination.kind === 'C' || destination.kind === 'W') {
    const base = destination.kind === 'W' ? destination.base : destination.address;
    contractExists = (await readContract(cfg, base)).state !== 'missing';
  }
  return {
    destination,
    destinationExists,
    balance,
    problems,
    contractDestination: destination.kind === 'C' || destination.kind === 'W',
    contractExists,
  };
}

export type SendPreparation =
  | { readonly ok: true; readonly check: SendCheck; readonly prepared: PreparedCall }
  | { readonly ok: false; readonly check: SendCheck };

/** Checks, then builds and signs the transfer. Nothing is signed when a check fails. */
export async function prepareSend(
  cfg: ChainConfig,
  params: {
    readonly feePayer: FeePayer;
    readonly authorization: AccountAuthorization;
    readonly to: string;
    readonly amount: bigint;
    readonly token?: string;
    readonly validForLedgers?: number;
  },
): Promise<SendPreparation> {
  const token = params.token ?? cfg.nativeToken;
  const check = await checkSend(cfg, { from: params.authorization.account, to: params.to, amount: params.amount, token });
  if (check.problems.length > 0) return { ok: false, check };
  const prepared = await prepareContractCall(cfg, {
    feePayer: params.feePayer,
    call: transferCall(token, params.authorization.account, params.to, params.amount),
    authorization: params.authorization,
    ...(params.validForLedgers === undefined ? {} : { validForLedgers: params.validForLedgers }),
    label: 'send',
  });
  return { ok: true, check, prepared };
}
