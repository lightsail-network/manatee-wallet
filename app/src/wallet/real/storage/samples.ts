// One complete example of every stored record and every variant, for tests.
// Typed against the records, so a field added to a record must be added here.

import type { StoredOperation, StoredRecords, StoredSubmission, TxRecord } from './records';

const HASH = 'ab'.repeat(32);
const KEY32 = 'cd'.repeat(32);
const P256 = '04' + 'ef'.repeat(64);
const B64 = 'AAAAAQ==';
const CRED = 'q83vEjRWeJA';

const RESTORED = { restoredEntries: 0 };
const RECORD: TxRecord = {
  ...RESTORED,
  version: 1,
  networkPassphrase: 'Standalone Network ; February 2017',
  source: 'GABC',
  sequence: '42',
  inclusionFee: '100',
  operations: [B64],
  sorobanData: B64,
  maxLedger: 1060,
  authExpirationLedger: 1060,
  hash: HASH,
  envelope: B64,
  label: 'send',
};

export const SAMPLE_SUBMISSIONS: StoredSubmission[] = [
  { walletAddress: 'CBQH', ticket: { kind: 'send', hash: HASH, authExpiresAtLedger: 1060, to: 'GDXK', amount: '400000000' }, record: RECORD, submittedAt: 1 },
  { walletAddress: 'CBQH', ticket: { kind: 'swap', venue: 'aquarius', hash: HASH, authExpiresAtLedger: 1036, from: { code: 'XLM' }, to: { id: 'CCW6', code: 'USDC' }, amountIn: '5000000000' }, record: { ...RECORD, label: 'swap' }, submittedAt: 4 },
  { ticket: { kind: 'top-up', hash: HASH, authExpiresAtLedger: 1060, amount: '6800000' }, record: { ...RECORD, firstLedger: 1000, maxFee: '20000000', supersedes: [HASH] }, submittedAt: 2 },
  { ticket: { kind: 'account-change', hash: HASH, authExpiresAtLedger: 1060, change: 'rename' }, record: { ...RECORD, sorobanData: null, authExpirationLedger: null }, submittedAt: 3 },
];

export const SAMPLE_OPERATIONS: StoredOperation[] = [
  {
    kind: 'add-passkey',
    id: 'op-1',
    walletAddress: 'CBQH',
    name: 'manatee#03',
    passkey: { credentialId: CRED, publicKey: P256, feePublicKey: KEY32 },
    hardeningKeyHash: '6b'.repeat(32),
    doneSteps: ['fee-account'],
    pending: [{ step: 'add', record: RECORD }],
    startedAt: 1,
  },
  {
    // Stored before the hardening key's hash was kept: the key itself.
    kind: 'add-passkey',
    id: 'op-1c',
    walletAddress: 'CBQH',
    name: 'manatee#05',
    passkey: { credentialId: CRED, publicKey: P256, feePublicKey: KEY32 },
    hardeningPublicKey: '6b'.repeat(2592),
    doneSteps: ['fee-account'],
    pending: [],
    startedAt: 1,
  },
  {
    kind: 'add-passkey',
    id: 'op-1b',
    walletAddress: 'CBQH',
    name: 'manatee#04',
    passkey: { credentialId: CRED, publicKey: '5a'.repeat(2592), algorithm: 'ML-DSA-87', feePublicKey: KEY32 },
    doneSteps: [],
    pending: [],
    startedAt: 1,
  },
  { kind: 'remove-passkey', id: 'op-2', name: 'manatee#02', credentialId: CRED, doneSteps: ['remove'], pending: [], startedAt: 1 },
  { kind: 'replace-recovery-code', id: 'op-3', oldBackupSigner: 'ab'.repeat(32), newRecovery: { publicKey: 'cd'.repeat(2592), backupFeeSignerPublicKey: 'ef'.repeat(32) }, doneSteps: [], pending: [{ step: 'replace', record: RECORD }], startedAt: 1 },
  { kind: 'replace-recovery-code', id: 'op-3b', doneSteps: ['replace'], pending: [], startedAt: 1 },
  { kind: 'fee-account', id: 'op-4', walletAddress: 'CBQH', doneSteps: [], pending: [], startedAt: 1 },
  { kind: 'protection', id: 'op-5', credentialId: CRED, passkeyName: 'manatee#01', change: 'on', startedAt: 1 },
];

export const SAMPLE_RECORDS: StoredRecords = {
  lastAccount: { walletAddress: 'CBQH', credentialId: CRED, usedAt: 1 },
  creation: {
    stage: 'awaiting-funds',
    plan: {
      version: 1,
      networkPassphrase: 'Standalone Network ; February 2017',
      account: 'CBQH',
      feeAccount: 'GABC',
      backupSignerPublicKey: KEY32,
      lookupPublicKey: KEY32,
      wasmHash: KEY32,
      ops: B64,
      deployArgs: [B64, B64],
      // New plans: the passkey's check only.
      checks: { passkey: { ruleId: 0, entry: B64 } },
      checksExpireAt: 2000,
    },
    passkey: { credentialId: CRED, publicKey: P256, name: 'manatee#01' },
    pending: RECORD,
    setupDone: ['account'],
    startedAt: 1,
  },
  submissions: SAMPLE_SUBMISSIONS,
  operations: SAMPLE_OPERATIONS,
  rpc: { mode: 'custom', url: 'https://rpc.example.org' },
  swapMargin: 100,
  signedSwaps: [{ walletAddress: 'CBQH', nonce: '9223372036854775807', expirationLedger: 1024 }],
};

/** A creation stored before the recovery code stopped signing a check: it still reads (the check is dropped once loaded). */
export const SAMPLE_OLDER_CREATION: StoredRecords['creation'] = {
  ...SAMPLE_RECORDS.creation,
  plan: { ...SAMPLE_RECORDS.creation.plan, checks: { passkey: { ruleId: 0, entry: B64 }, recovery: { ruleId: 1, entry: B64 } } },
};
