/**
 * Stellar strkeys (SEP-23): `base32(version_byte || payload ||
 * crc16_xmodem(version_byte || payload))`, RFC 4648 without padding, the CRC
 * little-endian.
 *
 * | Kind | Prefix | Version byte | Payload | Length |
 * |---|---|---|---|---|
 * | Ed25519 account | `G` | `6 << 3` | public key (32) | 56 |
 * | Contract | `C` | `2 << 3` | contract id (32) | 56 |
 * | Muxed account | `M` | `12 << 3` | public key (32) \|\| id (8, big-endian) | 69 |
 * | Muxed contract | `W` | `22 << 3` | contract id (32) \|\| id (8, big-endian) | 69 |
 */
import { base32nopad } from '@scure/base';
import { concatBytes } from './bytes.ts';
import { CONTRACT_ID_LENGTH, ED25519_PUBLIC_KEY_LENGTH } from './constants.ts';
import { ManateeError, assertLength } from './errors.ts';

/** SEP-23 version bytes. */
export const STRKEY_VERSION = {
  account: 6 << 3, // G
  contract: 2 << 3, // C
  muxedAccount: 12 << 3, // M
  claimableBalance: 1 << 3, // B
  liquidityPool: 11 << 3, // L
  muxedContract: 22 << 3, // W
} as const;
const U64_MAX = (1n << 64n) - 1n;
const VERSION_ACCOUNT = STRKEY_VERSION.account;
const VERSION_CONTRACT = STRKEY_VERSION.contract;

function crc16xmodem(data: Uint8Array): number {
  let crc = 0;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** Encodes any strkey: `base32(version || payload || crc16_le)`. */
export function encodeStrKey(version: number, payload: Uint8Array): string {
  const body = concatBytes(new Uint8Array([version]), payload);
  const crc = crc16xmodem(body);
  return base32nopad.encode(concatBytes(body, new Uint8Array([crc & 0xff, crc >>> 8])));
}

/** Decodes a strkey of one version and payload length; anything else is an `invalid-address` error. */
function decode(version: number, text: string, what: string, payloadLength = 32): Uint8Array {
  const fail = (): never => {
    throw new ManateeError('invalid-address', `not a valid ${what} address`);
  };
  const rawLength = payloadLength + 3;
  if (typeof text !== 'string' || text.length !== Math.ceil((rawLength * 8) / 5)) return fail();
  let raw: Uint8Array;
  try {
    raw = base32nopad.decode(text); // rejects non-zero padding bits and lower case
  } catch {
    return fail();
  }
  if (raw.length !== rawLength || raw[0] !== version) return fail();
  const crc = crc16xmodem(raw.subarray(0, rawLength - 2));
  if (raw[rawLength - 2] !== (crc & 0xff) || raw[rawLength - 1] !== crc >>> 8) return fail();
  return raw.slice(1, rawLength - 2);
}

function idBytes(id: bigint): Uint8Array {
  if (typeof id !== 'bigint' || id < 0n || id > U64_MAX) {
    throw new ManateeError('invalid-field', 'a muxed id is an unsigned 64-bit integer');
  }
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, id);
  return out;
}

const idOf = (payload: Uint8Array): bigint =>
  new DataView(payload.buffer, payload.byteOffset + 32, 8).getBigUint64(0);

/** `G…` address of an Ed25519 public key. */
export function encodeAccountAddress(ed25519PublicKey: Uint8Array): string {
  assertLength(ed25519PublicKey, ED25519_PUBLIC_KEY_LENGTH, 'Ed25519 public key');
  return encodeStrKey(VERSION_ACCOUNT, ed25519PublicKey);
}

export function decodeAccountAddress(address: string): Uint8Array {
  return decode(VERSION_ACCOUNT, address, 'account (G)');
}

/** `C…` address of a 32-byte contract id. */
export function encodeContractAddress(contractId: Uint8Array): string {
  assertLength(contractId, CONTRACT_ID_LENGTH, 'contract id');
  return encodeStrKey(VERSION_CONTRACT, contractId);
}

export function decodeContractAddress(address: string): Uint8Array {
  return decode(VERSION_CONTRACT, address, 'contract (C)');
}

/** `M…` address: an Ed25519 account with a 64-bit id. */
export function encodeMuxedAccountAddress(ed25519PublicKey: Uint8Array, id: bigint): string {
  assertLength(ed25519PublicKey, ED25519_PUBLIC_KEY_LENGTH, 'Ed25519 public key');
  return encodeStrKey(STRKEY_VERSION.muxedAccount, concatBytes(ed25519PublicKey, idBytes(id)));
}

export function decodeMuxedAccountAddress(address: string): {
  readonly publicKey: Uint8Array;
  readonly id: bigint;
} {
  const payload = decode(STRKEY_VERSION.muxedAccount, address, 'muxed account (M)', 40);
  return { publicKey: payload.slice(0, 32), id: idOf(payload) };
}

/** `W…` address: a contract with a 64-bit id. */
export function encodeMuxedContractAddress(contractId: Uint8Array, id: bigint): string {
  assertLength(contractId, CONTRACT_ID_LENGTH, 'contract id');
  return encodeStrKey(STRKEY_VERSION.muxedContract, concatBytes(contractId, idBytes(id)));
}

export function decodeMuxedContractAddress(address: string): {
  readonly contractId: Uint8Array;
  readonly id: bigint;
} {
  const payload = decode(STRKEY_VERSION.muxedContract, address, 'muxed contract (W)', 40);
  return { contractId: payload.slice(0, 32), id: idOf(payload) };
}

export type DecodedAddress =
  | { readonly type: 'account'; readonly publicKey: Uint8Array }
  | { readonly type: 'contract'; readonly contractId: Uint8Array };

/** Decodes a `G…` or `C…` address. Other strkey kinds (muxed, pool, …) are rejected. */
export function decodeAddress(address: string): DecodedAddress {
  if (typeof address === 'string' && address.startsWith('G')) {
    return { type: 'account', publicKey: decodeAccountAddress(address) };
  }
  if (typeof address === 'string' && address.startsWith('C')) {
    return { type: 'contract', contractId: decodeContractAddress(address) };
  }
  throw new ManateeError('invalid-address', 'expected a G… or C… address');
}

/** `G…` + id → `M…`; `C…` + id → `W…`. */
export function muxAddress(address: string, id: bigint): string {
  const d = decodeAddress(address);
  return d.type === 'account'
    ? encodeMuxedAccountAddress(d.publicKey, id)
    : encodeMuxedContractAddress(d.contractId, id);
}

/** `M…` → `G…` and id; `W…` → `C…` and id. */
export function unmuxAddress(address: string): { readonly address: string; readonly id: bigint } {
  if (typeof address === 'string' && address.startsWith('M')) {
    const m = decodeMuxedAccountAddress(address);
    return { address: encodeAccountAddress(m.publicKey), id: m.id };
  }
  if (typeof address === 'string' && address.startsWith('W')) {
    const w = decodeMuxedContractAddress(address);
    return { address: encodeContractAddress(w.contractId), id: w.id };
  }
  throw new ManateeError('invalid-address', 'expected an M… or W… address');
}

/** What a send destination is. `invalid` for anything that is not exactly a valid G, M, C or W strkey. */
export type Destination =
  | { readonly kind: 'G'; readonly address: string; readonly publicKey: Uint8Array }
  | {
      readonly kind: 'M';
      readonly address: string;
      readonly base: string;
      readonly id: bigint;
      readonly publicKey: Uint8Array;
    }
  | { readonly kind: 'C'; readonly address: string; readonly contractId: Uint8Array }
  | {
      readonly kind: 'W';
      readonly address: string;
      readonly base: string;
      readonly id: bigint;
      readonly contractId: Uint8Array;
    }
  | { readonly kind: 'invalid' };

/** Classifies a destination string. Does not trim or change case: pass what the user means to send to. */
export function classifyDestination(text: string): Destination {
  try {
    switch (typeof text === 'string' ? text[0] : undefined) {
      case 'G':
        return { kind: 'G', address: text, publicKey: decodeAccountAddress(text) };
      case 'C':
        return { kind: 'C', address: text, contractId: decodeContractAddress(text) };
      case 'M': {
        const m = decodeMuxedAccountAddress(text);
        return {
          kind: 'M',
          address: text,
          base: encodeAccountAddress(m.publicKey),
          id: m.id,
          publicKey: m.publicKey,
        };
      }
      case 'W': {
        const w = decodeMuxedContractAddress(text);
        return {
          kind: 'W',
          address: text,
          base: encodeContractAddress(w.contractId),
          id: w.id,
          contractId: w.contractId,
        };
      }
      default:
        return { kind: 'invalid' };
    }
  } catch {
    return { kind: 'invalid' };
  }
}
