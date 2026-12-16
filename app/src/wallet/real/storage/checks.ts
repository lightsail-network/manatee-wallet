import type { PasskeyAlgorithm } from '@manatee/core';
import type { AddStep, ProtectionChange, RemoveStep, ReplaceStep, RpcChoice, SetupStep, SubmissionTicket, AccountChange } from '../../types';
import type {
  CreationPlan,
  LastAccount,
  NewPasskeyPublic,
  StoredOperation,
  StoredRecords,
  StoredStep,
  StoredSubmission,
  TxRecord,
  UnfinishedCreation,
} from './records';
import { arrayOf, base64, base64url, hex, literal, nullable, number, oneOf, shape, string, type Check } from './validate';

const setupStep = literal<SetupStep>('account', 'check', 'fee-account', 'move');
const addStep = literal<AddStep>('fee-account', 'add');
const removeStep = literal<RemoveStep>('remove', 'fee-account');
const replaceStep = literal<ReplaceStep>('old-backup', 'replace', 'fee-account');
const feeStep = literal<'fee-account'>('fee-account');
const change = literal<ProtectionChange>('on', 'off');
const accountChange = literal<AccountChange>(
  'rename',
  'protection-step-1',
  'protection-step-2',
  'protection-undo',
  'add-passkey',
  'remove-passkey',
  'replace-recovery-code',
  'fee-account',
  'protection',
);

const lastAccount = shape<LastAccount>({ walletAddress: string, credentialId: base64url, usedAt: number });

const digits: Check<string> = (v): v is string => typeof v === 'string' && /^\d+$/.test(v);
const one = (v: unknown): v is 1 => v === 1;

/** @manatee/chain's transaction record. */
const txRecordFields = {
  version: one,
  networkPassphrase: string,
  source: string,
  sequence: digits,
  inclusionFee: digits,
  memo: (v: unknown): v is string | undefined => v === undefined || string(v),
  operations: arrayOf(base64),
  sorobanData: nullable(base64),
  maxLedger: number,
  authExpirationLedger: nullable(number),
  hash: hex(32),
  envelope: base64,
  label: string,
};
/** Newer chain records count the archived entries they restore; older ones did not, and still read. */
const restored = { restoredEntries: (v: unknown): v is number => v === undefined || (typeof v === 'number' && Number.isInteger(v)) };
/** Newer chain records bound the envelope's first ledger and fee, and name the envelopes they replaced; older ones did not. */
const bounds = {
  firstLedger: (v: unknown): v is number | undefined => v === undefined || (typeof v === 'number' && Number.isInteger(v)),
  maxFee: (v: unknown): v is string | undefined => v === undefined || digits(v),
  supersedes: (v: unknown): v is readonly string[] | undefined => v === undefined || arrayOf(hex(32))(v),
  // Kept from a transaction a site asked for; the wallet's own records have none.
  timeBounds: (v: unknown): v is { minTime: string; maxTime: string } | undefined => v === undefined || shape<{ minTime: string; maxTime: string }>({ minTime: digits, maxTime: digits })(v),
  minLedger: (v: unknown): v is number | undefined => v === undefined || (typeof v === 'number' && Number.isInteger(v)),
};
const txRecord = shape<TxRecord>({ ...txRecordFields, ...restored, ...bounds } as { [K in keyof TxRecord]-?: Check<TxRecord[K]> });

const presigned = shape<CreationPlan['checks']['passkey']>({ ruleId: number, entry: base64 });

/** @manatee/chain's creation plan. */
const plan = shape<CreationPlan>({
  version: one,
  networkPassphrase: string,
  account: string,
  feeAccount: string,
  backupSignerPublicKey: hex(32),
  lookupPublicKey: hex(32),
  wasmHash: hex(32),
  ops: base64,
  deployArgs: arrayOf(base64),
  // New plans hold no recovery check (its signature would carry the code's public key); older ones do.
  checks: shape<CreationPlan['checks']>({ passkey: presigned, recovery: (v: unknown): v is CreationPlan['checks']['recovery'] => v === undefined || presigned(v) }),
  checksExpireAt: number,
});

/** A stored passkey key: its algorithm (none: P-256, as before ML-DSA passkeys) and bytes of exactly that algorithm's length. */
const KEY_BYTES: Record<PasskeyAlgorithm, number> = { 'P-256': 65, 'ML-DSA-44': 1312, 'ML-DSA-65': 1952, 'ML-DSA-87': 2592 };
const keyAlgorithm = (v: unknown): v is PasskeyAlgorithm | undefined => v === undefined || (typeof v === 'string' && Object.hasOwn(KEY_BYTES, v));
function withKey<T extends { publicKey: string; algorithm?: PasskeyAlgorithm }>(check: Check<T>): Check<T> {
  return (v): v is T => check(v) && hex(KEY_BYTES[v.algorithm ?? 'P-256'])(v.publicKey);
}
const anyHex: Check<string> = (v): v is string => typeof v === 'string' && /^(?:[0-9a-f]{2})+$/.test(v);

const creation = shape<UnfinishedCreation>({
  stage: literal('awaiting-funds', 'deployed'),
  plan,
  passkey: withKey(shape<UnfinishedCreation['passkey']>({ credentialId: base64url, publicKey: anyHex, algorithm: keyAlgorithm, name: string })),
  pending: nullable(txRecord),
  setupDone: arrayOf(setupStep),
  startedAt: number,
});

const ticket: Check<SubmissionTicket> = oneOf<SubmissionTicket>(
  shape<Extract<SubmissionTicket, { kind: 'send' }>>({
    kind: literal('send'),
    addAsset: (v): v is boolean | undefined => v === undefined || typeof v === 'boolean',
    relay: (v): v is { memo: string } | undefined => v === undefined || shape<{ memo: string }>({ memo: string })(v),
    hash: hex(32),
    authExpiresAtLedger: number,
    to: string,
    amount: digits,
    // Tickets stored before other assets are XLM sends, without it.
    asset: (v): v is { id: string; code: string } | undefined => v === undefined || shape<{ id: string; code: string }>({ id: string, code: string })(v),
  }),
  shape<Extract<SubmissionTicket, { kind: 'top-up' }>>({
    kind: literal('top-up'),
    hash: hex(32),
    authExpiresAtLedger: number,
    amount: digits,
  }),
  shape<Extract<SubmissionTicket, { kind: 'account-change' }>>({ kind: literal('account-change'), hash: hex(32), authExpiresAtLedger: number, change: accountChange }),
);

/** Newer records name their wallet; older ones did not, and still read. */
const walletAddress = (v: unknown): v is string | undefined => v === undefined || string(v);

const submission = shape<StoredSubmission>({
  walletAddress, ticket, record: txRecord, submittedAt: number,
  addFee: (v): v is string | undefined => v === undefined || digits(v),
  relayFee: (v): v is string | undefined => v === undefined || digits(v),
});

function stepOf<S extends string>(step: Check<S>): Check<StoredStep<S>> {
  return shape<StoredStep<S>>({ step, record: txRecord });
}

const newPasskey = withKey(shape<NewPasskeyPublic>({ credentialId: base64url, publicKey: anyHex, algorithm: keyAlgorithm, feePublicKey: hex(32) }));

const operation: Check<StoredOperation> = oneOf<StoredOperation>(
  shape<Extract<StoredOperation, { kind: 'add-passkey' }>>({
    kind: literal('add-passkey'),
    id: string,
    walletAddress,
    name: string,
    passkey: newPasskey,
    hardeningKeyHash: (v: unknown): v is string | undefined => v === undefined || hex(32)(v),
    hardeningPublicKey: (v: unknown): v is string | undefined => v === undefined || hex(2592)(v),
    doneSteps: arrayOf(addStep),
    pending: arrayOf(stepOf(addStep)),
    startedAt: number,
  }),
  shape<Extract<StoredOperation, { kind: 'remove-passkey' }>>({
    kind: literal('remove-passkey'),
    id: string,
    walletAddress,
    name: string,
    credentialId: base64url,
    doneSteps: arrayOf(removeStep),
    pending: arrayOf(stepOf(removeStep)),
    startedAt: number,
  }),
  shape<Extract<StoredOperation, { kind: 'replace-recovery-code' }>>({
    kind: literal('replace-recovery-code'),
    id: string,
    walletAddress,
    oldBackupSigner: (v: unknown): v is string | undefined => v === undefined || hex(32)(v),
    newRecovery: (v: unknown): v is { publicKey: string; backupFeeSignerPublicKey: string } | undefined =>
      v === undefined || shape<{ publicKey: string; backupFeeSignerPublicKey: string }>({ publicKey: hex(2592), backupFeeSignerPublicKey: hex(32) })(v),
    doneSteps: arrayOf(replaceStep),
    pending: arrayOf(stepOf(replaceStep)),
    startedAt: number,
  }),
  shape<Extract<StoredOperation, { kind: 'fee-account' }>>({
    kind: literal('fee-account'),
    id: string,
    walletAddress,
    doneSteps: arrayOf(feeStep),
    pending: arrayOf(stepOf(feeStep)),
    startedAt: number,
  }),
  shape<Extract<StoredOperation, { kind: 'protection' }>>({ kind: literal('protection'), id: string, walletAddress, credentialId: base64url, passkeyName: string, change, startedAt: number }),
);

const rpc: Check<RpcChoice> = oneOf<RpcChoice>(
  shape<{ mode: 'default' }>({ mode: literal('default') }),
  shape<{ mode: 'custom'; url: string }>({ mode: literal('custom'), url: string }),
);

/** The guard for each record. */
export const RECORD_CHECKS: { [K in keyof StoredRecords]: Check<StoredRecords[K]> } = {
  lastAccount,
  creation,
  submissions: arrayOf(submission),
  operations: arrayOf(operation),
  rpc,
};
