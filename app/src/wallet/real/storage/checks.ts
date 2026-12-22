import { MAX_NONCE } from '@manatee/chain';
import type { PasskeyAlgorithm } from '@manatee/core';
import { isSwapMargin } from '../../../lib/swapMargin';
import { isSwapVenue } from '../../../lib/swapVenues';
import type { AddStep, ProtectionChange, RemoveStep, ReplaceStep, RpcChoice, SetupStep, SubmissionTicket, TicketAsset, AccountChange } from '../../types';
import type {
  CreationPlan,
  LastAccount,
  NewPasskeyPublic,
  SignedSwap,
  StoredOperation,
  StoredRecords,
  StoredStep,
  StoredSubmission,
  TxRecord,
  UnfinishedCreation,
} from './records';
import { arrayOf, base64, base64url, hex, literal, nullable, number, oneOf, optional, shape, string, type Check } from './validate';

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
const integer: Check<number> = (v): v is number => Number.isInteger(v);
const one = (v: unknown): v is 1 => v === 1;

/** @manatee/chain's transaction record. */
const txRecordFields = {
  version: one,
  networkPassphrase: string,
  source: string,
  sequence: digits,
  inclusionFee: digits,
  memo: optional(string),
  operations: arrayOf(base64),
  sorobanData: nullable(base64),
  maxLedger: number,
  authExpirationLedger: nullable(number),
  hash: hex(32),
  envelope: base64,
  label: string,
};
/** Newer chain records count the archived entries they restore; older ones did not, and still read. */
const restored = { restoredEntries: optional(integer) };
/** Newer chain records bound the envelope's first ledger and fee, and name the envelopes they replaced; older ones did not. */
const bounds = {
  firstLedger: optional(integer),
  maxFee: optional(digits),
  supersedes: optional(arrayOf(hex(32))),
  // Kept from a transaction a site asked for; the wallet's own records have none.
  timeBounds: optional(shape<{ minTime: string; maxTime: string }>({ minTime: digits, maxTime: digits })),
  minLedger: optional(integer),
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
  checks: shape<CreationPlan['checks']>({ passkey: presigned, recovery: optional(presigned) }),
  checksExpireAt: number,
});

/** A stored passkey key: its algorithm (none: P-256, as before ML-DSA passkeys) and bytes of exactly that algorithm's length. */
const KEY_BYTES: Record<PasskeyAlgorithm, number> = { 'P-256': 65, 'ML-DSA-44': 1312, 'ML-DSA-65': 1952, 'ML-DSA-87': 2592 };
const keyAlgorithm = optional((v): v is PasskeyAlgorithm => typeof v === 'string' && Object.hasOwn(KEY_BYTES, v));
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

const ticketAsset = shape<TicketAsset>({ id: optional(string), code: string });

const ticket: Check<SubmissionTicket> = oneOf<SubmissionTicket>(
  shape<Extract<SubmissionTicket, { kind: 'send' }>>({
    kind: literal('send'),
    addAsset: optional((v): v is boolean => typeof v === 'boolean'),
    relay: optional(shape<{ memo: string }>({ memo: string })),
    hash: hex(32),
    authExpiresAtLedger: number,
    to: string,
    amount: digits,
    // Tickets stored before other assets are XLM sends, without it.
    asset: optional(shape<{ id: string; code: string }>({ id: string, code: string })),
  }),
  shape<Extract<SubmissionTicket, { kind: 'swap' }>>({
    kind: literal('swap'),
    venue: isSwapVenue,
    hash: hex(32),
    authExpiresAtLedger: number,
    from: ticketAsset,
    to: ticketAsset,
    amountIn: digits,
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
const walletAddress = optional(string);

const submission = shape<StoredSubmission>({
  walletAddress, ticket, record: txRecord, submittedAt: number,
  addFee: optional(digits),
  relayFee: optional(digits),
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
    hardeningKeyHash: optional(hex(32)),
    hardeningPublicKey: optional(hex(2592)),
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
    oldBackupSigner: optional(hex(32)),
    newRecovery: optional(shape<{ publicKey: string; backupFeeSignerPublicKey: string }>({ publicKey: hex(2592), backupFeeSignerPublicKey: hex(32) })),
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

const nonce: Check<string> = (v): v is string => digits(v) && v.length <= 19 && BigInt(v) <= MAX_NONCE;
const signedSwap = shape<SignedSwap>({ walletAddress: string, nonce, expirationLedger: (v): v is number => Number.isSafeInteger(v) });

const rpc: Check<RpcChoice> = oneOf<RpcChoice>(
  shape<{ mode: 'default' }>({ mode: literal('default') }),
  shape<{ mode: 'custom'; url: string }>({ mode: literal('custom'), url: string }),
);

/** The kinds of ticket this version knows. */
const TICKET_KINDS: Record<SubmissionTicket['kind'], true> = { send: true, swap: true, 'top-up': true, 'account-change': true };

/**
 * A submission of a kind of ticket, or a swap at a venue, that this version
 * does not know: a newer one's. Not malformed, only not for this version.
 */
function isUnknownSubmission(entry: unknown): boolean {
  const ticket = typeof entry === 'object' && entry !== null && 'ticket' in entry ? entry.ticket : null;
  if (typeof ticket !== 'object' || ticket === null || !('kind' in ticket) || typeof ticket.kind !== 'string') return false;
  if (!Object.hasOwn(TICKET_KINDS, ticket.kind)) return true;
  return ticket.kind === 'swap' && 'venue' in ticket && typeof ticket.venue === 'string' && !isSwapVenue(ticket.venue);
}

/** Of the records that are lists: which entries are left as they are, neither read nor dropped. */
export const UNKNOWN_ENTRIES: { [K in keyof StoredRecords]?: (entry: unknown) => boolean } = { submissions: isUnknownSubmission };

/** The guard for each record. */
export const RECORD_CHECKS: { [K in keyof StoredRecords]: Check<StoredRecords[K]> } = {
  lastAccount,
  creation,
  submissions: arrayOf(submission),
  operations: arrayOf(operation),
  rpc,
  swapMargin: isSwapMargin,
  signedSwaps: arrayOf(signedSwap),
};
