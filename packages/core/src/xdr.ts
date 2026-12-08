/**
 * The few Stellar XDR encodings the spec hashes. Written out by hand so that
 * the bytes are visible; the tests check them against `@stellar/stellar-base`.
 *
 * XDR (RFC 4506): integers and union discriminants are 4-byte big-endian,
 * fixed-length opaques (Hash, uint256) are written as is, an optional
 * (`T*`) is a 4-byte 0/1 flag followed by the value.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { concatBytes, u32be } from './bytes.ts';
import { ManateeError, assertLength } from './errors.ts';
import { decodeAddress, decodeContractAddress } from './strkey.ts';

/** `SCValType` discriminants used here. */
export const SCV_VEC = 16;
export const SCV_ADDRESS = 18;
/** `SCAddressType`. */
export const SC_ADDRESS_TYPE_ACCOUNT = 0;
export const SC_ADDRESS_TYPE_CONTRACT = 1;
/** `PublicKeyType`. */
export const PUBLIC_KEY_TYPE_ED25519 = 0;
/** `EnvelopeType`. */
export const ENVELOPE_TYPE_CONTRACT_ID = 8;
/** `ContractIDPreimageType`. */
export const CONTRACT_ID_PREIMAGE_FROM_ADDRESS = 0;
export const CONTRACT_ID_PREIMAGE_FROM_ASSET = 1;
/** `AssetType` of a classic asset with a code of 1–4 or 5–12 characters. */
export const ASSET_TYPE_CREDIT_ALPHANUM4 = 1;
export const ASSET_TYPE_CREDIT_ALPHANUM12 = 2;

/** XDR of the `SCAddress` of a `G…` or `C…` address. */
export function scAddressXdr(address: string): Uint8Array {
  const decoded = decodeAddress(address);
  if (decoded.type === 'contract') {
    return concatBytes(u32be(SC_ADDRESS_TYPE_CONTRACT), decoded.contractId);
  }
  return concatBytes(u32be(SC_ADDRESS_TYPE_ACCOUNT), u32be(PUBLIC_KEY_TYPE_ED25519), decoded.publicKey);
}

/** `XDR(Address(x))`: the `SCVal` of type address. 40 bytes for `C…`, 44 for `G…`. */
export function scValAddressXdr(address: string): Uint8Array {
  return concatBytes(u32be(SCV_ADDRESS), scAddressXdr(address));
}

/**
 * `XDR(Vec(elements))`: the `SCVal` of type vec (`SCVec *vec`, so present flag 1),
 * given the XDR of each element `SCVal`. Elements are not parsed, only checked
 * to be non-empty and 4-byte aligned.
 */
export function scValVecXdr(elementsXdr: readonly Uint8Array[]): Uint8Array {
  for (const element of elementsXdr) {
    if (!(element instanceof Uint8Array) || element.length === 0 || element.length % 4 !== 0) {
      throw new ManateeError('invalid-length', 'each element must be the XDR of one SCVal');
    }
  }
  return concatBytes(u32be(SCV_VEC), u32be(1), u32be(elementsXdr.length), ...elementsXdr);
}

/** `SHA-256(network passphrase)`. */
export function networkId(networkPassphrase: string): Uint8Array {
  return sha256(utf8ToBytes(networkPassphrase));
}

/**
 * The id of a contract created by another contract:
 * `SHA-256(XDR(HashIDPreimage::ContractID { networkID, FROM_ADDRESS { address: deployer, salt } }))`.
 */
export function contractIdFromDeployer(
  networkPassphrase: string,
  deployer: string,
  salt: Uint8Array,
): Uint8Array {
  assertLength(salt, 32, 'salt');
  decodeContractAddress(deployer); // must be a C… address
  return sha256(
    concatBytes(
      u32be(ENVELOPE_TYPE_CONTRACT_ID),
      networkId(networkPassphrase),
      u32be(CONTRACT_ID_PREIMAGE_FROM_ADDRESS),
      scAddressXdr(deployer),
      salt,
    ),
  );
}

/**
 * XDR of a classic `Asset`: `CREDIT_ALPHANUM4` for a code of 1 to 4
 * characters, `CREDIT_ALPHANUM12` for 5 to 12, the code padded with zeros,
 * then the issuer's `AccountID`. Codes are letters and digits only.
 */
export function classicAssetXdr(code: string, issuer: string): Uint8Array {
  if (!/^[A-Za-z0-9]{1,12}$/.test(code)) throw new ManateeError('invalid-field', 'an asset code is 1 to 12 letters or digits');
  const decoded = decodeAddress(issuer);
  if (decoded.type !== 'account') throw new ManateeError('invalid-field', 'an asset issuer is a G… account');
  const four = code.length <= 4;
  const padded = new Uint8Array(four ? 4 : 12);
  padded.set(utf8ToBytes(code));
  return concatBytes(u32be(four ? ASSET_TYPE_CREDIT_ALPHANUM4 : ASSET_TYPE_CREDIT_ALPHANUM12), padded, u32be(PUBLIC_KEY_TYPE_ED25519), decoded.publicKey);
}

/**
 * The id of a classic asset's Stellar Asset Contract:
 * `SHA-256(XDR(HashIDPreimage::ContractID { networkID, FROM_ASSET { asset } }))`.
 */
export function stellarAssetContractId(networkPassphrase: string, code: string, issuer: string): Uint8Array {
  return sha256(concatBytes(u32be(ENVELOPE_TYPE_CONTRACT_ID), networkId(networkPassphrase), u32be(CONTRACT_ID_PREIMAGE_FROM_ASSET), classicAssetXdr(code, issuer)));
}
