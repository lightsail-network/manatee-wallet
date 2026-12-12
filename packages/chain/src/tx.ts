/**
 * Transactions paid for by a fee account, and the record the caller stores
 * before submitting.
 *
 * A record is plain JSON: it holds everything needed to submit, check, or
 * rebuild the envelope with a new sequence number. It holds no secret.
 */
import { bytesToHex, ed25519KeyPairFromSeed, ed25519Sign, wipe } from '@manatee/core';
import { Account, Memo, TransactionBuilder, xdr } from '@stellar/stellar-sdk/base';
import { type ChainConfig, feeLimits } from './config.ts';
import { FeeTooHighError } from './fees.ts';
import { readClassicAccount } from './read.ts';

/** Who pays: a classic account, and one of its signers. */
export interface FeePayer {
  /** The fee account (`G…`), the transaction's source. */
  readonly address: string;
  /** The Ed25519 public key of the signer that signs (may differ from the address). */
  readonly signerPublicKey: Uint8Array;
  /**
   * Signs a 32-byte transaction hash. Absent for an external payer: the
   * envelope is then left unsigned, for someone else to sign and submit.
   */
  readonly sign?: (hash: Uint8Array) => Promise<Uint8Array>;
}

/** An account that pays and signs elsewhere: transactions for it are exported unsigned. */
export function externalFeePayer(address: string): FeePayer {
  return { address, signerPublicKey: new Uint8Array(32) };
}

/**
 * A fee payer that signs in software with an Ed25519 secret key (a fee key
 * or the backup signer). The key is used where it is, not copied: wiping it
 * ends the payer (signing then throws).
 */
export function softwareFeePayer(address: string, secretKey: Uint8Array): FeePayer {
  const kp = ed25519KeyPairFromSeed(secretKey);
  const publicKey = kp.publicKey;
  wipe(kp.secretKey);
  return {
    address,
    signerPublicKey: publicKey,
    sign: async (hash) => {
      if (secretKey.every((b) => b === 0)) throw new Error('the fee key was forgotten');
      return ed25519Sign(secretKey, hash);
    },
  };
}

export interface TxRecord {
  readonly version: 1;
  readonly networkPassphrase: string;
  /** The source and fee account. */
  readonly source: string;
  /** The sequence number of this envelope, decimal. */
  readonly sequence: string;
  /** Inclusion fee per operation in stroops, decimal. A contract call adds its `sorobanData` resource fee on top. */
  readonly inclusionFee: string;
  /** A classic payment's memo. Rebuilds must carry it too. */
  readonly memo?: string;
  /** Base64 `Operation`s. */
  readonly operations: readonly string[];
  /** Base64 `SorobanTransactionData`, for a contract call. */
  readonly sorobanData: string | null;
  /** The envelope's ledger bounds end here: it can be in a ledger below this one, not in this one or later. */
  readonly maxLedger: number;
  /** The latest ledger when it was built: it cannot be in a ledger before this one. Absent in records from before. */
  readonly firstLedger?: number;
  /** The most its fee may be, stroops, decimal: a rebuild keeps under it. Absent in records from before. */
  readonly maxFee?: string;
  /** Hashes of earlier envelopes with the same sequence number this one replaced (a higher fee); any of them may be the one applied. */
  readonly supersedes?: readonly string[];
  /** For a contract call: the ledger the signed authorisation expires at. */
  readonly authExpirationLedger: number | null;
  /** Time bounds kept from a transaction a site asked for, unix seconds, decimal (0: none). Absent: none. */
  readonly timeBounds?: { readonly minTime: string; readonly maxTime: string };
  /** The ledger bounds' lower end kept from a transaction a site asked for. Absent: 0. */
  readonly minLedger?: number;
  /** Hex transaction hash. */
  readonly hash: string;
  /** Base64 signed `TransactionEnvelope`. */
  readonly envelope: string;
  /** What the transaction does, for the caller's progress display. */
  readonly label: string;
  /** How many archived entries the transaction restores (its fee includes that). */
  readonly restoredEntries: number;
}

export interface BuildParams {
  readonly source: string;
  readonly sequence: bigint;
  /** Per operation, stroops. */
  readonly inclusionFee: bigint;
  readonly memo?: string;
  readonly operations: readonly xdr.Operation[];
  readonly sorobanData?: string | null;
  readonly maxLedger: number;
  readonly authExpirationLedger?: number | null;
  readonly restoredEntries?: number;
  readonly label: string;
  /** The latest ledger now. */
  readonly firstLedger?: number;
  /** Default `feeLimits(cfg).call`. */
  readonly maxFee?: bigint;
  readonly supersedes?: readonly string[];
  /** Time bounds, unix seconds (maxTime 0: none). Default: none. */
  readonly timeBounds?: { readonly minTime: bigint; readonly maxTime: bigint };
  /** The ledger bounds' lower end. Default 0. */
  readonly minLedger?: number;
}

/** Time bounds are kept as JavaScript numbers by the builder. */
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const isMemoId = (memo: string) => /^(0|[1-9][0-9]*)$/.test(memo);

/** For text, end is the string index after the last code point that fits. */
export function paymentMemoError(memo: string): { reason: 'id-too-large' } | { reason: 'too-long'; end: number } | null {
  if (isMemoId(memo)) {
    return memo.length > 20 || BigInt(memo) >= (1n << 64n) ? { reason: 'id-too-large' } : null;
  }
  const { read } = new TextEncoder().encodeInto(memo, new Uint8Array(28));
  return read === memo.length ? null : { reason: 'too-long', end: read };
}

/** An optional unsigned 64-bit ID or at most 28 UTF-8 bytes of text. */
export function validPaymentMemo(memo: string): boolean {
  return paymentMemoError(memo) === null;
}

function build(cfg: ChainConfig, p: BuildParams) {
  // TransactionBuilder increments the account's sequence number, so start one lower.
  const builder = new TransactionBuilder(new Account(p.source, (p.sequence - 1n).toString()), {
    fee: p.inclusionFee.toString(),
    networkPassphrase: cfg.networkPassphrase,
  });
  if (p.memo) {
    if (p.sorobanData || !validPaymentMemo(p.memo)) throw new RangeError('invalid payment memo');
    // Preserve leading zeroes in a reference exactly as entered.
    builder.addMemo(isMemoId(p.memo) ? Memo.id(p.memo) : Memo.text(p.memo));
  }
  for (const op of p.operations) builder.addOperation(op);
  if (p.timeBounds === undefined) builder.setTimeout(0);
  else builder.setTimebounds(Number(p.timeBounds.minTime), Number(p.timeBounds.maxTime));
  builder.setLedgerbounds(p.minLedger ?? 0, p.maxLedger);
  if (p.sorobanData) builder.setSorobanData(p.sorobanData);
  // The builder sets fee = inclusion fee × operations + the resource fee of `sorobanData`.
  return builder.build();
}

/** Builds the envelope, has the fee payer sign it, and returns the record to store. */
export async function buildSignedRecord(cfg: ChainConfig, p: BuildParams, payer: FeePayer): Promise<TxRecord> {
  if (payer.address !== p.source) throw new Error('the fee payer must be the source');
  // A maximum of 0 would mean no bound at all.
  if (!Number.isInteger(p.maxLedger) || p.maxLedger <= 0) throw new RangeError('maxLedger must be a ledger number');
  if (p.minLedger !== undefined && (!Number.isInteger(p.minLedger) || p.minLedger < 0 || p.minLedger >= p.maxLedger)) throw new RangeError('minLedger must be below maxLedger');
  if (p.timeBounds !== undefined) {
    const { minTime, maxTime } = p.timeBounds;
    if (minTime < 0n || maxTime < 0n || minTime > MAX_SAFE || maxTime > MAX_SAFE || (maxTime !== 0n && maxTime < minTime)) throw new RangeError('invalid time bounds');
  }
  const tx = build(cfg, p);
  const maxFee = p.maxFee ?? feeLimits(cfg).call;
  const fee = BigInt(tx.fee);
  if (fee > maxFee) throw new FeeTooHighError(fee, maxFee);
  const hash = tx.hash();
  if (payer.sign !== undefined) {
    const signature = await payer.sign(hash);
    tx.addDecoratedSignature(new xdr.DecoratedSignature({ hint: payer.signerPublicKey.slice(28), signature }));
  }
  return {
    version: 1,
    networkPassphrase: cfg.networkPassphrase,
    source: p.source,
    sequence: p.sequence.toString(),
    inclusionFee: p.inclusionFee.toString(),
    ...(p.memo ? { memo: p.memo } : {}),
    operations: p.operations.map((op) => op.toXDR('base64')),
    sorobanData: p.sorobanData ?? null,
    maxLedger: p.maxLedger,
    ...(p.firstLedger === undefined ? {} : { firstLedger: p.firstLedger }),
    maxFee: maxFee.toString(),
    ...(p.supersedes === undefined || p.supersedes.length === 0 ? {} : { supersedes: [...p.supersedes] }),
    authExpirationLedger: p.authExpirationLedger ?? null,
    ...(p.timeBounds === undefined ? {} : { timeBounds: { minTime: p.timeBounds.minTime.toString(), maxTime: p.timeBounds.maxTime.toString() } }),
    ...(p.minLedger === undefined || p.minLedger === 0 ? {} : { minLedger: p.minLedger }),
    hash: bytesToHex(hash),
    envelope: tx.toEnvelope().toXDR('base64'),
    label: p.label,
    restoredEntries: p.restoredEntries ?? 0,
  };
}

/**
 * The same transaction with another sequence number, or another inclusion
 * fee, signed again, under the same fee limit. The authorisation entries are
 * untouched. Every earlier hash is kept in `supersedes`, whatever the
 * sequence number: an envelope the RPC did not show yet may be the one that
 * was applied.
 */
export async function rebuildRecord(
  cfg: ChainConfig,
  record: TxRecord,
  sequence: bigint,
  payer: FeePayer,
  options: { readonly inclusionFee?: bigint } = {},
): Promise<TxRecord> {
  return buildSignedRecord(
    cfg,
    {
      source: record.source,
      sequence,
      inclusionFee: options.inclusionFee ?? BigInt(record.inclusionFee),
      ...(record.memo ? { memo: record.memo } : {}),
      operations: record.operations.map((o) => xdr.Operation.fromXDR(o, 'base64')),
      sorobanData: record.sorobanData,
      maxLedger: record.maxLedger,
      authExpirationLedger: record.authExpirationLedger,
      restoredEntries: record.restoredEntries ?? 0,
      label: record.label,
      ...(record.firstLedger === undefined ? {} : { firstLedger: record.firstLedger }),
      ...(record.maxFee === undefined ? {} : { maxFee: BigInt(record.maxFee) }),
      supersedes: [...(record.supersedes ?? []), record.hash],
      ...(record.timeBounds === undefined ? {} : { timeBounds: { minTime: BigInt(record.timeBounds.minTime), maxTime: BigInt(record.timeBounds.maxTime) } }),
      ...(record.minLedger === undefined ? {} : { minLedger: record.minLedger }),
    },
    payer,
  );
}

/** What a record's envelope pays at most, stroops: inclusion fee for every operation plus the resource fee. */
export function recordFee(record: TxRecord): bigint {
  const tx = TransactionBuilder.fromXDR(record.envelope, record.networkPassphrase);
  return BigInt(tx.fee);
}

/** The next sequence number of a classic account. Throws if it does not exist. */
export async function nextSequence(cfg: ChainConfig, address: string): Promise<bigint> {
  const a = await readClassicAccount(cfg, address);
  if (a.state !== 'live') throw new FeeAccountMissingError(address);
  return a.value.sequence + 1n;
}

export class FeeAccountMissingError extends Error {
  readonly address: string;
  constructor(address: string) {
    super(`the fee account ${address} does not exist yet`);
    this.name = 'FeeAccountMissingError';
    this.address = address;
  }
}
