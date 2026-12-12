/**
 * Sending from the wallet to `G…`, `M…`, `C…` or `W…`.
 *
 * The cases the network would refuse are told apart before anything is
 * signed where that is possible: an invalid destination, a non-positive
 * amount, too little balance, XLM to a `G…` (or `M…`) account that does
 * not exist yet with less than 1 XLM (the minimum to create it), and another
 * asset to a `G…` (or `M…`) account that cannot hold it: no such account, no
 * trustline for the asset, a trustline its issuer has not authorised, or one
 * without room for the amount.
 */
import { type Destination, classifyDestination, prepareAuthEntry, scAddressFromStrKey } from '@manatee/core';
import { type ClassicAsset, canReceiveAsset, stellarAssetContract } from '../assets.ts';
import type { ChainConfig } from '../config.ts';
import { type AccountAuthorization, type PreparedCall, type UnsignedCall, prepareContractCall, recordContractCall } from '../invoke.ts';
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
  | 'new-account-minimum'
  /** Another asset to a `G…`/`M…` account that cannot hold it (no account, no authorised trustline, or no room under its limit). */
  | 'cannot-receive';

export interface SendCheck {
  readonly destination: Destination;
  /** Whether the destination's classic account exists (null for contracts and non-native tokens). */
  readonly destinationExists: boolean | null;
  /**
   * For another asset than XLM to a `G…`/`M…` destination: whether that
   * account can receive it (see `canReceiveAsset`). Null for contracts, for
   * XLM, and for a token whose classic asset was not given.
   */
  readonly destinationCanReceive: boolean | null;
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

/**
 * Everything that can be checked before signing. `asset`: the classic asset
 * of a token that is not XLM (its Stellar Asset Contract is the token, or it
 * throws), so that a send to a `G…`/`M…` account can be checked against its
 * trustline. Without it, a token's own contract is given as `token` and that
 * check is not made.
 */
export async function checkSend(
  cfg: ChainConfig,
  params: { readonly from: string; readonly to: string; readonly amount: bigint; readonly token?: string; readonly asset?: ClassicAsset },
): Promise<SendCheck> {
  const token = tokenOf(cfg, params);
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
  let destinationCanReceive: boolean | null = null;
  if ((destination.kind === 'G' || destination.kind === 'M') && token !== cfg.nativeToken && params.asset !== undefined) {
    const base = destination.kind === 'M' ? destination.base : destination.address;
    destinationCanReceive = await canReceiveAsset(cfg, { account: base, asset: params.asset, amount: params.amount > 0n ? params.amount : 0n });
    if (!destinationCanReceive) problems.push('cannot-receive');
  }
  let contractExists: boolean | null = null;
  if (destination.kind === 'C' || destination.kind === 'W') {
    const base = destination.kind === 'W' ? destination.base : destination.address;
    contractExists = (await readContract(cfg, base)).state !== 'missing';
  }
  return {
    destination,
    destinationExists,
    destinationCanReceive,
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
    readonly asset?: ClassicAsset;
    readonly validForLedgers?: number;
  },
): Promise<SendPreparation> {
  const token = tokenOf(cfg, params);
  const check = await checkSend(cfg, {
    from: params.authorization.account,
    to: params.to,
    amount: params.amount,
    token,
    ...(params.asset === undefined ? {} : { asset: params.asset }),
  });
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

/** The token a send moves: `token`, else the asset's contract, else XLM. A token and an asset that disagree are refused. */
function tokenOf(cfg: ChainConfig, params: { readonly token?: string; readonly asset?: ClassicAsset }): string {
  const fromAsset = params.asset === undefined ? undefined : stellarAssetContract(params.asset, cfg.networkPassphrase);
  if (params.token !== undefined && fromAsset !== undefined && params.token !== fromAsset) {
    throw new Error(`the token ${params.token} is not the contract of ${params.asset?.code}`);
  }
  return params.token ?? fromAsset ?? cfg.nativeToken;
}

/**
 * First use of an issued asset. The relay cannot receive it yet. Simulate the
 * transfer to the checked recipient for balance, archive and fee checks only.
 * Discard that digest. Prepare the exact wallet-to-relay invocation locally,
 * with the fresh nonce and credential type of the checked entry. After the
 * line exists completeContractCall enforces this signed invocation on chain.
 */
export async function recordFirstRelayTransfer(cfg: ChainConfig, params: {
  account: string; source: string; ruleId: number; asset: ClassicAsset; to: string; amount: bigint;
}): Promise<UnsignedCall> {
  const { account, source, ruleId, asset, to, amount } = params;
  const token = stellarAssetContract(asset, cfg.networkPassphrase);
  const trial = await recordContractCall(cfg, { account, source, ruleId, call: transferCall(token, account, to, amount) });
  const signer = trial.entries.find((entry) => 'digest' in entry);
  if (!signer) throw new Error('missing transfer authorization');
  const call = transferCall(token, account, source, amount);
  const rootInvocation = {
    function: { type: 'contractFn' as const, contract: scAddressFromStrKey(token), functionName: call.fn, args: call.args },
    subInvocations: [],
  };
  const entry = prepareAuthEntry({ credentials: signer.entry.credentials, rootInvocation }, {
    networkPassphrase: cfg.networkPassphrase, account, signatureExpirationLedger: trial.expiresAt,
    contextRuleIds: [ruleId], expectedInvocation: rootInvocation,
  });
  return { ...trial, call, digest: entry.digest, entries: [entry] };
}
