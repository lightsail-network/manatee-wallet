/**
 * Section 7: recovery index registration.
 *
 *   message   = SHA-256("manatee-wallet/recovery-index/v1" || XDR(Address(index contract)) || XDR(Address(account)))
 *   signature = Ed25519.sign(lookup key, message)
 *   register(lookup_pk: BytesN<32>, account: Address, signature: BytesN<64>)
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { ascii, concatBytes, wipe } from './bytes.ts';
import { RECOVERY_INDEX_DOMAIN } from './constants.ts';
import { ed25519KeyPairFromSeed, ed25519Sign } from './keys.ts';
import { decodeContractAddress } from './strkey.ts';
import { scValAddressXdr } from './xdr.ts';

/** The bytes that are hashed. `indexContract` must be `C…`; `account` may be `C…` or `G…`. */
export function recoveryIndexPreimage(indexContract: string, account: string): Uint8Array {
  decodeContractAddress(indexContract);
  return concatBytes(ascii(RECOVERY_INDEX_DOMAIN), scValAddressXdr(indexContract), scValAddressXdr(account));
}

/** The 32-byte message the lookup key signs. */
export function recoveryIndexMessage(indexContract: string, account: string): Uint8Array {
  return sha256(recoveryIndexPreimage(indexContract, account));
}

export interface RecoveryIndexRegistration {
  /** `lookup_pk` argument of `register`. */
  readonly lookupPublicKey: Uint8Array;
  readonly message: Uint8Array;
  /** `signature` argument of `register`. */
  readonly signature: Uint8Array;
}

/** Signs a registration with the lookup key's 32-byte secret key. */
export function signRecoveryIndexRegistration(
  lookupSecretKey: Uint8Array,
  indexContract: string,
  account: string,
): RecoveryIndexRegistration {
  const message = recoveryIndexMessage(indexContract, account);
  const { publicKey, secretKey } = ed25519KeyPairFromSeed(lookupSecretKey);
  try {
    return { lookupPublicKey: publicKey, message, signature: ed25519Sign(secretKey, message) };
  } finally {
    wipe(secretKey);
  }
}
