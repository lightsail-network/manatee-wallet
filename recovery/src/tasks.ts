/**
 * What the tool does on the chain, as tasks of one or more transactions.
 * The page shows a task's summary, asks once, then runs its steps in order.
 */
import {
  type ChainConfig,
  type ContractCall,
  type ListedAsset,
  byOrder,
  NEW_ACCOUNT_MINIMUM,
  canReceiveAsset,
  readContract,
  prepareRecoveryTransfers,
  readBalances,
  type FeePayer,
  type FeeSource,
  type Outcome,
  type RecoveryLookup,
  type TxRecord,
  type WalletAccount,
  feeSignerHousekeeping,
  findWalletByRecoveryCode,
  prepareAddPasskey,
  prepareBatch,
  prepareFeeSignerChange,
  prepareRecoveryTransfer,
  prepareRemoveRule,
  prepareSweepFeeAccount,
  readClassicAccount,
  readWalletAccount,
  recordFee,
  externalFeePayer,
  softwareFeePayer,
  checkRecoveryRule,
  checkPasskeyRule,
  walletContracts,
  recoveryAuthorization,
  recoveryFeeSources,
  prepareContractCall,
  transferCall,
  type ClassicAccount,
} from '@manatee/chain';
import {
  classifyDestination,
  type NewPasskey,
  type RecoveryPublicKeys,
  addRecoveryRuleOp,
  deriveRecoveryKeys,
  recoveryCodeToSeed64,
  registerRecoveryOp,
  selfCheckRecoveryKeys,
  wipe,
} from '@manatee/core';

export type Found = Extract<RecoveryLookup, { state: 'found' }>;

export interface Session {
  /** Changed only while a task runs with a fee limit the person agreed to. */
  cfg: ChainConfig;
  found: Found;
  /** The assets the network lists besides XLM. */
  assets: readonly ListedAsset[];
}

/** A token the wallet holds: XLM (`asset` null) or a listed asset. */
export interface Holding {
  readonly token: string;
  readonly code: string;
  readonly asset: ListedAsset | null;
  readonly amount: bigint;
}

export interface WalletInfo {
  readonly wallet: WalletAccount;
  /** XLM. */
  readonly balance: bigint;
  /** What it holds above zero: XLM first, then the listed assets in order. */
  readonly holdings: readonly Holding[];
  readonly feeAccount: ClassicAccount | null;
  readonly sources: { readonly walletFeeAccount: FeeSource; readonly ownAccount: FeeSource };
}

/**
 * The wallet's fee account paying through the backup signer of the code the
 * session holds now: after a replacement switched the session, the new
 * code's.
 */
export function feeAccountPayer(s: Session): FeePayer {
  return softwareFeePayer(s.found.feeAccount, s.found.keys.backup.secretKey);
}

export async function loadWallet(s: Session): Promise<WalletInfo> {
  const [wallet, read, sources] = await Promise.all([
    readWalletAccount(s.cfg, s.found.account),
    // XLM, every listed asset and the fee account, in one request.
    readBalances(s.cfg, { holder: s.found.account, tokens: [s.cfg.nativeToken, ...s.assets.map((a) => a.contract)], account: s.found.feeAccount }),
    recoveryFeeSources(s.cfg, s.found),
  ]);
  // An archived wallet is read in full; the first transaction restores what is archived.
  if (wallet.state === 'missing') throw new Error('the wallet is not readable');
  const amount = (token: string) => read.tokens.get(token)?.amount ?? 0n;
  const holdings: Holding[] = [
    { token: s.cfg.nativeToken, code: 'XLM', asset: null, amount: amount(s.cfg.nativeToken) },
    ...byOrder(s.assets).map((a) => ({ token: a.contract, code: a.code, asset: a, amount: amount(a.contract) })),
  ].filter((h) => h.amount > 0n);
  const feeAccount = read.account?.state === 'live' ? read.account.value : null;
  return { wallet: wallet.value, balance: amount(s.cfg.nativeToken), holdings, feeAccount, sources };
}

export type StepName =
  | 'move'
  | 'sweep'
  | 'removeRule'
  | 'feeSigners'
  | 'addRecovery'
  | 'addBackupSigner'
  | 'removeOldRecovery'
  | 'addFeeSigner'
  | 'addRule';

export interface Step {
  readonly name: StepName;
  /** `fee-account`: must be paid by the wallet's fee account through the backup signer of the code the session holds at that step (`feeAccountPayer`). */
  readonly payer: 'chosen' | 'fee-account';
  /** Builds and signs the transaction; null when there is nothing to do. */
  readonly prepare: (payer: FeePayer, previous: readonly Outcome[]) => Promise<TxRecord | null>;
  /** Runs as soon as this step's transaction is confirmed, before the next step. */
  readonly confirmed?: () => Promise<void>;
  /** Run again after it was confirmed, until it has nothing left to do (at most this many times in all). */
  readonly repeat?: number;
}

/** A task found nothing to move: the amount left after the fee is not above zero. */
export class NothingToMoveError extends Error {
  constructor() {
    super('nothing to move after the fee');
    this.name = 'NothingToMoveError';
  }
}

export interface Task {
  readonly steps: readonly Step[];
  /** A single contract call that can be exported instead (only moving assets). */
  readonly exportCall?: ContractCall;
  /** Runs after every step went through (switching to a new recovery code, for example). */
  readonly after?: (outcomes: readonly Outcome[]) => Promise<void>;
  /** Runs when the task ends, whatever happened: forgets keys it kept. */
  readonly cleanup?: () => void;
}

export function moveTask(s: Session, params: { to: string; amount: bigint; token: string }): Task {
  return {
    steps: [
      {
        name: 'move',
        payer: 'chosen',
        prepare: async (payer) =>
          (await prepareRecoveryTransfer(s.cfg, { found: s.found, feePayer: payer, to: params.to, amount: params.amount, token: params.token }))
            .record,
      },
    ],
    exportCall: transferCall(params.token, s.found.account, params.to, params.amount),
  };
}

export interface MovePlan {
  /** What goes, in the order held. */
  readonly moving: readonly Holding[];
  /** What the destination cannot receive: another asset to an account without its trustline, or under 1 XLM to an account that does not exist. */
  readonly staying: readonly Holding[];
  /** For a `C…`/`W…` destination: whether a contract is there (null for accounts). */
  readonly contractExists: boolean | null;
}

/**
 * What moving everything to `to` would take along, checked before anything
 * is signed. To a `G…`/`M…` account: XLM needs the account to exist or at
 * least 1 XLM to create it, another asset an authorised trustline with room
 * (`canReceiveAsset`). To a contract nothing more is asked.
 */
export async function planMoveAll(s: Session, to: string, holdings: readonly Holding[]): Promise<MovePlan> {
  const d = classifyDestination(to);
  if (d.kind === 'invalid') throw new Error('not a destination');
  const base = d.kind === 'M' || d.kind === 'W' ? d.base : d.address;
  if (base === s.found.account) throw new Error('the wallet itself');
  if (d.kind === 'C' || d.kind === 'W') {
    return { moving: holdings, staying: [], contractExists: (await readContract(s.cfg, base)).state !== 'missing' };
  }
  const account = await readClassicAccount(s.cfg, base);
  const can = await Promise.all(
    holdings.map((h) =>
      h.asset === null ? account.state !== 'missing' || h.amount >= NEW_ACCOUNT_MINIMUM : account.state !== 'missing' && canReceiveAsset(s.cfg, { account: base, asset: h.asset, amount: h.amount }),
    ),
  );
  return { moving: holdings.filter((_, i) => can[i]), staying: holdings.filter((_, i) => !can[i]), contractExists: null };
}

/**
 * Moves everything of the given tokens out, in as few transactions as the
 * network's limits allow: each round reads what is left of them (one
 * request) and moves as many as fit in one transaction, until nothing is
 * left. What arrived in the meantime goes too.
 */
export function moveAllTask(s: Session, params: { to: string; holdings: readonly Holding[] }): Task {
  const [only] = params.holdings;
  let rounds = 0;
  return {
    steps: [
      {
        name: 'move',
        payer: 'chosen',
        repeat: params.holdings.length,
        prepare: async (payer) => {
          const first = rounds++ === 0;
          const read = await readBalances(s.cfg, { holder: s.found.account, tokens: params.holdings.map((h) => h.token) });
          const transfers = params.holdings.map((h) => ({ token: h.token, amount: read.tokens.get(h.token)?.amount ?? 0n })).filter((t) => t.amount > 0n);
          if (transfers.length === 0) {
            if (first) throw new NothingToMoveError();
            return null;
          }
          return (await prepareRecoveryTransfers(s.cfg, { found: s.found, feePayer: payer, to: params.to, transfers })).prepared.record;
        },
      },
    ],
    // Exported, it is one call: only for a single asset.
    ...(params.holdings.length === 1 && only ? { exportCall: transferCall(only.token, s.found.account, params.to, only.amount) } : {}),
  };
}

/**
 * Empties the fee account: merged into a `G…` account (everything arrives,
 * reserves included, less the fee), or its spendable XLM less this
 * transaction's own fee sent to a contract (the reserves stay).
 */
export function takeBackTask(s: Session, params: { to: string }): Task {
  return {
    steps: [
      {
        name: 'sweep',
        payer: 'fee-account',
        prepare: async (payer) => {
          if (params.to === s.found.feeAccount) throw new Error('the fee account cannot be emptied into itself');
          if (params.to.startsWith('G')) return prepareSweepFeeAccount(s.cfg, { feePayer: payer, destination: params.to });
          const fee = await readClassicAccount(s.cfg, s.found.feeAccount);
          if (fee.state !== 'live') throw new NothingToMoveError();
          const spendable = fee.value.spendable;
          const prepare = (amount: bigint, by: FeePayer) =>
            prepareContractCall(s.cfg, {
              feePayer: by,
              call: transferCall(s.cfg.nativeToken, s.found.feeAccount, params.to, amount),
              label: 'take-back',
            });
          if (spendable <= 0n) throw new NothingToMoveError();
          // A pass nobody signs gives this transaction's fee (the amount does not change it). The signed one may
          // come out dearer: then it is sized again, so that amount and fee never exceed what can be spent.
          let cost = recordFee((await prepare(spendable, externalFeePayer(s.found.feeAccount))).record);
          for (let pass = 0; pass < 3; pass++) {
            const amount = spendable - cost;
            if (amount <= 0n) throw new NothingToMoveError();
            const prepared = await prepare(amount, payer);
            const charged = recordFee(prepared.record);
            if (charged <= cost) return prepared.record;
            cost = charged;
          }
          throw new Error('the fee kept rising; try again');
        },
      },
    ],
  };
}

/**
 * The fee account's signers brought in line with the account's rules, paid
 * by the fee account through the backup signer: each change in its own
 * transaction (removals first, the backup signer's own removal last).
 */
function feeSignerStep(s: Session, name: StepName = 'feeSigners'): Step {
  return {
    name,
    payer: 'fee-account',
    repeat: 4,
    prepare: async (payer) => {
      const [wallet, fee] = await Promise.all([readWalletAccount(s.cfg, s.found.account), readClassicAccount(s.cfg, s.found.feeAccount)]);
      if (wallet.state === 'missing' || fee.state !== 'live') return null;
      const change = feeSignerHousekeeping(wallet.value.view, fee.value, payer.signerPublicKey);
      return change === null ? null : prepareFeeSignerChange(s.cfg, { feePayer: payer, change });
    },
  };
}

/** Design 2: only the fee account's signers, brought in line with the account. */
export function feeSignersTask(s: Session): Task {
  return { steps: [feeSignerStep(s)] };
}

export function removePasskeyTask(s: Session, ruleId: number, withFeeAccount: boolean): Task {
  const steps: Step[] = [
    {
      name: 'removeRule',
      payer: 'chosen',
      prepare: async (payer) => (await prepareRemoveRule(s.cfg, { feePayer: payer, authorization: recoveryAuthorization(s.found), ruleId })).record,
    },
  ];
  if (withFeeAccount) steps.push(feeSignerStep(s));
  return { steps };
}

/**
 * Replacing the recovery code with only the old code at hand takes two
 * batches (a batch may not remove the rule that signs it): add and register
 * the new code, signed by the old; remove the old, signed by the new. From
 * then on the session holds the new code. With the fee account, the new
 * code's backup signer joins it between the two batches (signed by the old
 * backup signer), and the old one leaves last (signed by the new): whatever
 * step fails, the code that is on the account can act on the fee account. Keys are derived from the new words only while a step
 * needs them. The new code's ML-DSA public key reaches the RPC first in the
 * removal it signs: it is checked locally before it is added, and its rule
 * is read back and compared before it signs.
 */
export function replaceCodeTask(s: Session, newWords: string, withFeeAccount: boolean): Task {
  const oldRuleId = s.found.rule.rule.id;
  // The old code's keys once the new one took over; its backup key still signs the fee account steps.
  let retired: Found | null = null;
  // The new code's public keys as added (no secret), and whether the account's rule was found to be exactly that.
  let added: RecoveryPublicKeys | null = null;
  let checked = false;
  const steps: Step[] = [
    {
      name: 'addRecovery',
      payer: 'chosen',
      prepare: async (payer) => {
        const seed = recoveryCodeToSeed64(newWords);
        let keys;
        try {
          keys = deriveRecoveryKeys(seed);
        } finally {
          wipe(seed);
        }
        try {
          // Checked here, while the words are in memory, by signatures that stay on this page: a signature
          // sent to the RPC, even only for a simulation, would carry the new code's public key.
          if (!selfCheckRecoveryKeys(keys)) throw new Error('the new recovery code does not sign as it should');
          const contracts = walletContracts(s.cfg);
          const recovery: RecoveryPublicKeys = {
            publicKey: keys.signing.publicKey,
            backupFeeSignerPublicKey: keys.backupFeeSigner.publicKey,
            feeAccountPublicKey: s.found.rule.feeAccountPublicKey,
          };
          const ops = [
            addRecoveryRuleOp({ contracts, recovery }),
            registerRecoveryOp({ contracts, account: s.found.account, lookupSecretKey: keys.lookup.secretKey }),
          ];
          const record = (await prepareBatch(s.cfg, { feePayer: payer, authorization: recoveryAuthorization(s.found), ops, label: 'add-recovery-code' })).record;
          added = recovery;
          checked = false;
          return record;
        } finally {
          wipe(keys.signing.secretKey, keys.lookup.secretKey, keys.backupFeeSigner.secretKey);
        }
      },
      // Once confirmed, before the old code is removed and before the new one signs anything: the account's
      // rule for the new code is exactly the one computed for it (read only; nothing is signed).
      confirmed: async () => {
        if (added === null) throw new Error('the new recovery code was not added');
        const check = await checkRecoveryRule(s.cfg, { account: s.found.account, recovery: added });
        if (check.state !== 'ok') throw new Error('the new recovery code is not on the wallet as it should be');
        checked = true;
      },
    },
    ...(withFeeAccount
      ? [
          {
            name: 'addBackupSigner' as const,
            payer: 'fee-account' as const,
            prepare: async (payer: FeePayer) => {
              if (!checked || added === null) throw new Error('the new recovery code was not checked on the wallet');
              return prepareFeeSignerChange(s.cfg, { feePayer: payer, change: { add: [added.backupFeeSignerPublicKey] } });
            },
          },
        ]
      : []),
    {
      name: 'removeOldRecovery',
      payer: 'chosen',
      prepare: async (payer) => {
        if (!checked) throw new Error('the new recovery code was not checked on the wallet');
        const next = await findWalletByRecoveryCode(s.cfg, newWords, s.found.account);
        try {
          if (next.state !== 'found') throw new Error('the new recovery code is not on the wallet');
          return (
            await prepareBatch(s.cfg, {
              feePayer: payer,
              authorization: recoveryAuthorization(next),
              ops: [{ op: 'RemoveRule', ruleId: oldRuleId }],
              label: 'remove-old-recovery-code',
            })
          ).record;
        } finally {
          forgetKeys(next);
        }
      },
      // The old code is gone from the account: from here on the session is the new code's.
      confirmed: async () => {
        const next = await findWalletByRecoveryCode(s.cfg, newWords, s.found.account);
        if (next.state !== 'found') {
          forgetKeys(next);
          throw new Error('the new recovery code is not on the wallet');
        }
        retired = s.found;
        s.found = next;
        forgetKeys(retired, { keepBackup: true });
      },
    },
  ];
  if (withFeeAccount) steps.push(feeSignerStep(s));
  return {
    steps,
    cleanup: () => {
      if (retired !== null) wipe(retired.keys.backup.secretKey);
    },
  };
}

export function addPasskeyTask(s: Session, passkey: NewPasskey, name: string, withFeeAccount: boolean): Task {
  const steps: Step[] = [];
  if (withFeeAccount) {
    steps.push({
      name: 'addFeeSigner',
      payer: 'fee-account',
      prepare: (payer) => prepareFeeSignerChange(s.cfg, { feePayer: payer, change: { add: [passkey.feePublicKey] } }),
    });
  }
  steps.push({
    name: 'addRule',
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

/**
 * Overwrites the secret keys derived from the words. `keepBackup` leaves the
 * backup signer's key for the fee account steps still to come (it signs its
 * own removal last); the caller forgets it after them.
 */
export function forgetKeys(found: Pick<Found, 'keys'>, options: { keepBackup?: boolean } = {}): void {
  wipe(found.keys.signing.secretKey, found.keys.lookup.secretKey);
  if (!options.keepBackup) wipe(found.keys.backup.secretKey);
}
