// StrKey encoding and checksums come from @manatee/core; this module only
// turns its answers into the reasons the send form explains.
import { decodeAccountAddress, decodeContractAddress, decodeMuxedAccountAddress, decodeMuxedContractAddress, muxAddress, unmuxAddress } from '@manatee/core';

const MAX_UINT64 = 18446744073709551615n;

/** The kinds of address a payment can go to: an account, one with a memo ID built in (M), a contract, one with a memo ID built in (W). */
export type DestinationType = 'G' | 'M' | 'C' | 'W';

export type DestinationCheck =
  | { ok: true; type: DestinationType; address: string }
  | { ok: false; reason: 'empty' }
  | { ok: false; reason: 'secret-key' | 'federation' | 'other-chain' | 'wrong-start' | 'bad-characters' }
  | { ok: false; reason: 'too-short' | 'too-long'; length: number; expected: number }
  | { ok: false; reason: 'own-wallet' | 'own-fee-account' };

export interface OwnAddresses {
  wallet: string;
  feeAccount: string;
}

/** Strips spaces and line breaks people paste along with an address. */
export function normalizeAddress(raw: string): string {
  return raw.replace(/\s+/g, '').toUpperCase();
}

const LENGTH: Record<DestinationType, number> = { G: 56, M: 69, C: 56, W: 69 };
const DECODE: Record<DestinationType, (address: string) => unknown> = {
  G: decodeAccountAddress,
  M: decodeMuxedAccountAddress,
  C: decodeContractAddress,
  W: decodeMuxedContractAddress,
};

/** True when core decodes it: right version byte, base32 and checksum. */
function decodes(type: DestinationType, address: string): boolean {
  try {
    DECODE[type](address);
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks a payment destination in the order a person would want to hear
 * about problems: the dangerous mix-ups first (a secret key), then the shape,
 * then the checksum, then whether it is one of the wallet's own addresses.
 */
export function checkDestination(raw: string, own?: OwnAddresses): DestinationCheck {
  const a = normalizeAddress(raw);
  if (!a) return { ok: false, reason: 'empty' };
  if (/^S[A-Z2-7]{55}$/.test(a)) return { ok: false, reason: 'secret-key' };
  if (a.includes('*')) return { ok: false, reason: 'federation' };
  if (/^0X/.test(a) || /^(BC1|1|3)/.test(a)) return { ok: false, reason: 'other-chain' };
  const first = a[0];
  if (first !== 'G' && first !== 'M' && first !== 'C' && first !== 'W') return { ok: false, reason: 'wrong-start' };
  const expected = LENGTH[first];
  if (!/^[A-Z0-9]+$/.test(a)) return { ok: false, reason: 'bad-characters' };
  if (a.length < expected) return { ok: false, reason: 'too-short', length: a.length, expected };
  if (a.length > expected) return { ok: false, reason: 'too-long', length: a.length, expected };
  // Right length, but a typo or a character outside base32: the checksum catches it.
  if (!decodes(first, a)) return { ok: false, reason: 'bad-characters' };
  // An M… or W… address pays the G… or C… address under it: the wallet's own are refused under a memo ID too.
  const underlying = first === 'M' || first === 'W' ? unmuxAddress(a).address : a;
  if (own && underlying === own.wallet) return { ok: false, reason: 'own-wallet' };
  if (own && underlying === own.feeAccount) return { ok: false, reason: 'own-fee-account' };
  return { ok: true, type: first, address: a };
}

/** True for a well-formed G… account address. */
export function isAccountAddress(text: string): boolean {
  return decodes('G', normalizeAddress(text));
}

/** True for a well-formed C… contract address. */
export function isContractAddress(text: string): boolean {
  return decodes('C', normalizeAddress(text));
}

/** The address a payment with a memo ID goes to: M… for a G… address, W… for a C… address. */
export function withMemoId(address: string, memoId: bigint): string | null {
  try {
    return muxAddress(address, memoId);
  } catch {
    return null;
  }
}

export type MemoIdCheck =
  | { ok: true; value: bigint }
  | { ok: false; reason: 'empty' | 'not-a-number' | 'too-large' };

/** A memo ID is an unsigned 64-bit number. Text memos are not supported. */
export function checkMemoId(raw: string): MemoIdCheck {
  const m = raw.trim();
  if (!m) return { ok: false, reason: 'empty' };
  if (!/^\d+$/.test(m)) return { ok: false, reason: 'not-a-number' };
  if (m.replace(/^0+/, '').length > 20 || BigInt(m) > MAX_UINT64) return { ok: false, reason: 'too-large' };
  return { ok: true, value: BigInt(m) };
}

/** "GDXK…T2LM": the first and last four characters. */
export function shortAddress(address: string): string {
  return address.length <= 9 ? address : `${address.slice(0, 4)}…${address.slice(-4)}`;
}

/** Groups of four, for reading an address aloud or comparing it by eye. */
export function groupAddress(address: string): string[] {
  return address.match(/.{1,4}/g) ?? [];
}
