/**
 * What the tool does on the chain, as tasks of one or more transactions.
 * The page shows what a task does, asks once, then runs its steps in order.
 */
import {
  type ChainConfig,
  type ClassicAccount,
  type FeePayer,
  type FeeSource,
  type ListedAsset,
  type RecoveryLookup,
  type SignerChange,
  type TxRecord,
  type WalletAccount,
  byOrder,
  checkPasskeyRule,
  feeAccountStatus,
  feeSignerHousekeeping,
  prepareAddPasskey,
  prepareContractCall,
  prepareFeeSignerChange,
  prepareMoveExcess,
  prepareRecoveryTransfer,
  prepareRemoveRule,
  readBalances,
  readClassicAccount,
  readWalletAccount,
  recoveryAuthorization,
  recoveryFeeSources,
  softwareFeePayer,
  transferCall,
} from '@manatee/chain';
import { type NewPasskey, wipe } from '@manatee/core';

export type Found = Extract<RecoveryLookup, { state: 'found' }>;

export interface Session {
  /** Changed only while a task runs with a fee limit the person agreed to, or when the RPC is changed. */
  cfg: ChainConfig;
  readonly found: Found;
  /** The assets the network lists besides XLM. */
  readonly assets: readonly ListedAsset[];
}

/** A token the wallet holds: XLM (`asset` null) or a listed asset. */
export interface Holding {
  readonly token: string;
  readonly code: string;
  readonly asset: ListedAsset | null;
  readonly amount: bigint;
}

/** Something in the Relay account that belongs in the wallet: a listed asset, or XLM above the fee balance (`asset` null). */
export interface RelayItem {
  readonly code: string;
  readonly asset: ListedAsset | null;
  readonly amount: bigint;
}

export interface RelayInfo {
  readonly address: string;
  /** Null when it does not exist. */
  readonly account: ClassicAccount | null;
  /** Whether the recovery code's backup signer can sign for it alone. */
  readonly signs: boolean;
  /** What it keeps for fees and can spend: at most 2 XLM when more is in it. */
  readonly feeBalance: bigint;
  /** What else is in it: the listed assets in order, then XLM above the fee balance. */
  readonly items: readonly RelayItem[];
  /** How its signers differ from the wallet's keys; null when they match (or it cannot be told). */
  readonly change: SignerChange | null;
}

export interface WalletInfo {
  readonly wallet: WalletAccount;
  /** XLM. */
  readonly balance: bigint;
  /** What it holds above zero: XLM first, then the listed assets in order. */
  readonly holdings: readonly Holding[];
  readonly relay: RelayInfo;
  readonly sources: { readonly walletFeeAccount: FeeSource; readonly ownAccount: FeeSource };
}

/** The Relay account paying through the recovery code's backup signer. */
export function relayPayer(s: Session): FeePayer {
  return softwareFeePayer(s.found.feeAccount, s.found.keys.backup.secretKey);
}

export async function loadWallet(s: Session): Promise<WalletInfo> {
  const [wallet, read, sources] = await Promise.all([
    readWalletAccount(s.cfg, s.found.account),
    // XLM and every listed asset in the wallet, and the Relay account with its lines, in one request.
    readBalances(s.cfg, {
      holder: s.found.account,
      tokens: [s.cfg.nativeToken, ...s.assets.map((a) => a.contract)],
      account: s.found.feeAccount,
      accountAssets: s.assets,
    }),
    recoveryFeeSources(s.cfg, s.found),
  ]);
  // An archived wallet is read in full; the first transaction restores what is archived.
  if (wallet.state === 'missing') throw new Error('the wallet is not readable');
  const amount = (token: string) => read.tokens.get(token)?.amount ?? 0n;
  const holdings: Holding[] = [
    { token: s.cfg.nativeToken, code: 'XLM', asset: null, amount: amount(s.cfg.nativeToken) },
    ...byOrder(s.assets).map((a) => ({ token: a.contract, code: a.code, asset: a, amount: amount(a.contract) })),
  ].filter((h) => h.amount > 0n);
  const relay = sources.walletFeeAccount;
  const account = relay.account;
  const status = account === null ? null : feeAccountStatus(s.cfg, account);
  const items: RelayItem[] = [];
  for (const a of byOrder(s.assets)) {
    const line = read.lines.get(a.contract);
    if (line !== undefined && line.authorized && line.balance > 0n) items.push({ code: a.code, asset: a, amount: line.balance });
  }
  // XLM last: moved after the assets, whose fees it pays, so that what it leaves is the fee balance.
  if (status?.shouldMoveExcess) items.push({ code: 'XLM', asset: null, amount: status.excess });
  return {
    wallet: wallet.value,
    balance: amount(s.cfg.nativeToken),
    holdings,
    relay: {
      address: s.found.feeAccount,
      account,
      signs: relay.signs,
      feeBalance: status === null ? 0n : status.shouldMoveExcess ? status.spendable - status.excess : status.spendable,
      items,
      change: account !== null && relay.signs ? feeSignerHousekeeping(wallet.value.view, account, s.found.keys.backup.publicKey) : null,
    },
    sources,
  };
}

/** Who pays a task's fees. */
export type Payment =
  /** Pays now; `relay` when it is the Relay account. */
  | { readonly kind: 'pay'; readonly payer: FeePayer; readonly relay: boolean }
  /** Needs a few XLM at `address` first. */
  | { readonly kind: 'fund'; readonly address: string; readonly relay: boolean }
  /** The task needs the Relay account, and this recovery code cannot use it. */
  | { readonly kind: 'none' };

/**
 * The Relay account, through the backup signer; when it holds too little, a
 * few XLM sent to it first. Only when it does not exist (or the backup
 * signer cannot sign for it) does the backup signer's own account pay, for
 * tasks that do not need the Relay account itself.
 */
export function payment(info: WalletInfo, relayOnly: boolean): Payment {
  const relay = info.sources.walletFeeAccount;
  const own = info.sources.ownAccount;
  if (relay.usable) return { kind: 'pay', payer: relay.payer, relay: true };
  if (relay.account !== null && relay.signs) return { kind: 'fund', address: relay.payer.address, relay: true };
  if (relayOnly) return { kind: 'none' };
  if (own.usable) return { kind: 'pay', payer: own.payer, relay: false };
  return { kind: 'fund', address: own.payer.address, relay: false };
}

export interface Step {
  /** What the checklist says while it runs. */
  readonly label: string;
  /** `relay`: paid by the Relay account through the backup signer, whatever pays the rest. */
  readonly payer: 'chosen' | 'relay';
  /** Builds and signs the transaction; null when there is nothing (more) to do. */
  readonly prepare: (payer: FeePayer) => Promise<TxRecord | null>;
  /** Runs as soon as this step's transaction is confirmed, before the next step. */
  readonly confirmed?: () => Promise<void>;
  /** Run again after it was confirmed, until it has nothing left to do (at most this many times in all). */
  readonly repeat?: number;
}

export interface Task {
  readonly steps: readonly Step[];
}

/** A task found nothing to move: the amount left after the fee is not above zero. */
export class NothingToMoveError extends Error {
  constructor() {
    super('nothing to move after the fee');
    this.name = 'NothingToMoveError';
  }
}

/** One asset out of the wallet, signed by the recovery code. */
export function moveTask(s: Session, params: { readonly to: string; readonly amount: bigint; readonly token: string; readonly label: string }): Task {
  return {
    steps: [
      {
        label: params.label,
        payer: 'chosen',
        prepare: async (payer) =>
          (await prepareRecoveryTransfer(s.cfg, { found: s.found, feePayer: payer, to: params.to, amount: params.amount, token: params.token })).record,
      },
    ],
  };
}

/**
 * What is in the Relay account, into the wallet: each listed asset by the
 * amount shown, in its own transaction from the Relay account; XLM above
 * the fee balance less this transaction's fee, so that the fee balance
 * stays. Trustlines stay as they are.
 */
export function intoWalletTask(s: Session, items: readonly (RelayItem & { readonly label: string })[]): Task {
  return {
    steps: items.map(
      (item): Step => ({
        label: item.label,
        payer: 'relay',
        prepare: async (payer) => {
          if (item.asset === null) {
            const prepared = await prepareMoveExcess(s.cfg, { feePayer: payer, wallet: s.found.account });
            if (prepared === null) throw new NothingToMoveError();
            return prepared.record;
          }
          const call = transferCall(item.asset.contract, s.found.feeAccount, s.found.account, item.amount);
          return (await prepareContractCall(s.cfg, { feePayer: payer, call, label: 'move-relay-asset' })).record;
        },
      }),
    ),
  };
}

/**
 * The Relay account's signers brought in line with the wallet's keys, paid
 * by the Relay account through the backup signer: each change in its own
 * transaction (removals first, the backup signer's own removal last).
 */
function relaySignersStep(s: Session, label: string): Step {
  return {
    label,
    payer: 'relay',
    repeat: 4,
    prepare: async (payer) => {
      const [wallet, fee] = await Promise.all([readWalletAccount(s.cfg, s.found.account), readClassicAccount(s.cfg, s.found.feeAccount)]);
      if (wallet.state === 'missing' || fee.state !== 'live') return null;
      const change = feeSignerHousekeeping(wallet.value.view, fee.value, payer.signerPublicKey);
      return change === null ? null : prepareFeeSignerChange(s.cfg, { feePayer: payer, change });
    },
  };
}

export function relaySignersTask(s: Session, label: string): Task {
  return { steps: [relaySignersStep(s, label)] };
}

/** Removes a passkey; with the Relay account (`relay`: that step's label), its fee key leaves the Relay account's signers after it. */
export function removePasskeyTask(s: Session, params: { readonly ruleId: number; readonly label: string; readonly relay: string | null }): Task {
  const steps: Step[] = [
    {
      label: params.label,
      payer: 'chosen',
      prepare: async (payer) => (await prepareRemoveRule(s.cfg, { feePayer: payer, authorization: recoveryAuthorization(s.found), ruleId: params.ruleId })).record,
    },
  ];
  if (params.relay !== null) steps.push(relaySignersStep(s, params.relay));
  return { steps };
}

/** Adds a passkey from an add request; with the Relay account (`relay`: that step's label), its fee key joins the Relay account's signers first. */
export function addPasskeyTask(s: Session, params: { readonly passkey: NewPasskey; readonly name: string; readonly label: string; readonly relay: string | null }): Task {
  const { passkey, name } = params;
  const steps: Step[] = [];
  if (params.relay !== null) {
    steps.push({
      label: params.relay,
      payer: 'relay',
      prepare: (payer) => prepareFeeSignerChange(s.cfg, { feePayer: payer, change: { add: [passkey.feePublicKey] } }),
    });
  }
  steps.push({
    label: params.label,
    payer: 'chosen',
    // An ML-DSA passkey's key is registered in the same batch, before its rule (core's addPasskeyOps).
    // A P-256 passkey is added hardened, with the hardening hash its request carries.
    prepare: async (payer) =>
      (await prepareAddPasskey(s.cfg, { feePayer: payer, authorization: recoveryAuthorization(s.found), name, passkey, hardeningKeyHash: passkey.hardeningKeyHash })).record,
    // Read back: the rule as computed (both signers for a P-256 passkey), and for an ML-DSA passkey its key in the registry.
    confirmed: async () => {
      const check = await checkPasskeyRule(s.cfg, { account: s.found.account, passkey, hardeningKeyHash: passkey.hardeningKeyHash });
      if (check.state !== 'ok') throw new Error('the new passkey is not on the wallet as it should be');
    },
  });
  return { steps };
}

/** Overwrites the secret keys derived from the words. */
export function forgetKeys(found: Pick<Found, 'keys'>): void {
  wipe(found.keys.signing.secretKey, found.keys.lookup.secretKey, found.keys.backup.secretKey);
}
