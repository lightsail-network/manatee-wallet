/** Section 4: passkey `user.id` = `0x01 || contract_id(32) || random(8)`, 41 bytes. */
import { concatBytes, secureRandomBytes } from './bytes.ts';
import { CONTRACT_ID_LENGTH, USER_ID } from './constants.ts';
import { ManateeError, assertLength } from './errors.ts';

export interface UserId {
  readonly version: typeof USER_ID.version;
  readonly contractId: Uint8Array;
  readonly random: Uint8Array;
}

/** Builds a `user.id`. `random` defaults to 8 bytes from `crypto.getRandomValues`. */
export function buildUserId(
  contractId: Uint8Array,
  random: Uint8Array = secureRandomBytes(USER_ID.randomLength),
): Uint8Array {
  assertLength(contractId, CONTRACT_ID_LENGTH, 'contract id');
  assertLength(random, USER_ID.randomLength, 'user.id random part');
  return concatBytes(new Uint8Array([USER_ID.version]), contractId, random);
}

/** Parses a `user.id` (the WebAuthn `userHandle`). Throws on any other length or version. */
export function parseUserId(userId: Uint8Array): UserId {
  if (userId.length > 0 && userId[0] !== USER_ID.version) {
    throw new ManateeError('unknown-version', `unknown user.id layout version ${userId[0]}`);
  }
  assertLength(userId, USER_ID.length, 'user.id');
  return {
    version: USER_ID.version,
    contractId: userId.slice(1, 1 + CONTRACT_ID_LENGTH),
    random: userId.slice(1 + CONTRACT_ID_LENGTH),
  };
}
