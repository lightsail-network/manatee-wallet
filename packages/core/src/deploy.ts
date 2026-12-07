/**
 * Section 8: creating an account through the deployer.
 *
 *   salt      = ephemeral_pk
 *   message   = SHA-256("manatee-wallet/deploy/v1" || XDR(Address(deployer)) || ephemeral_pk(32)
 *                       || wasm_hash(32) || SHA-256(XDR(Vec(constructor arguments))))
 *   signature = Ed25519.sign(ephemeral key, message)
 *   deploy(wasm_hash, ephemeral_pk, constructor_args, signature) -> Address
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { ascii, concatBytes, equalBytes, secureRandomBytes, wipe } from './bytes.ts';
import { DEPLOY_DOMAIN, ED25519_PUBLIC_KEY_LENGTH, WASM_HASH_LENGTH } from './constants.ts';
import { assertLength } from './errors.ts';
import { type Ed25519KeyPair, ed25519KeyPairFromSeed, ed25519Sign } from './keys.ts';
import { decodeContractAddress, encodeContractAddress } from './strkey.ts';
import { contractIdFromDeployer, scValAddressXdr, scValVecXdr } from './xdr.ts';

export interface DeployParams {
  /** The deployer contract, `C…`. */
  readonly deployer: string;
  readonly ephemeralPublicKey: Uint8Array;
  readonly wasmHash: Uint8Array;
  /**
   * The constructor arguments, each as the XDR of one `SCVal` (for example
   * `nativeToScVal(x).toXDR()` from the Stellar SDK). They are wrapped in an
   * `SCVal` vec and hashed.
   */
  readonly constructorArgs: readonly Uint8Array[];
}

/** A fresh one-time Ed25519 key pair from `crypto.getRandomValues`. */
export function generateEphemeralKeyPair(): Ed25519KeyPair {
  const seed = secureRandomBytes(32);
  try {
    return ed25519KeyPairFromSeed(seed);
  } finally {
    wipe(seed);
  }
}

/** `SHA-256(XDR(Vec(constructor arguments)))`. */
export function constructorArgsHash(constructorArgs: readonly Uint8Array[]): Uint8Array {
  return sha256(scValVecXdr(constructorArgs));
}

/** The bytes that are hashed into the deploy message. */
export function deployPreimage(params: DeployParams): Uint8Array {
  decodeContractAddress(params.deployer);
  assertLength(params.ephemeralPublicKey, ED25519_PUBLIC_KEY_LENGTH, 'ephemeral public key');
  assertLength(params.wasmHash, WASM_HASH_LENGTH, 'wasm hash');
  return concatBytes(
    ascii(DEPLOY_DOMAIN),
    scValAddressXdr(params.deployer),
    params.ephemeralPublicKey,
    params.wasmHash,
    constructorArgsHash(params.constructorArgs),
  );
}

/** The 32-byte message the ephemeral key signs. */
export function deployMessage(params: DeployParams): Uint8Array {
  return sha256(deployPreimage(params));
}

/** Signs with the ephemeral secret key; `params.ephemeralPublicKey` must belong to it. */
export function signDeploy(ephemeralSecretKey: Uint8Array, params: DeployParams): Uint8Array {
  const { publicKey, secretKey } = ed25519KeyPairFromSeed(ephemeralSecretKey);
  try {
    if (!equalBytes(publicKey, params.ephemeralPublicKey)) {
      throw new RangeError('ephemeralPublicKey does not match the secret key');
    }
    return ed25519Sign(secretKey, deployMessage(params));
  } finally {
    wipe(secretKey);
  }
}

/**
 * The 32-byte contract id of the account the deployer creates: derived from the
 * network, the deployer's address and `salt = ephemeral_pk`.
 */
export function deployedAccountContractId(
  networkPassphrase: string,
  deployer: string,
  ephemeralPublicKey: Uint8Array,
): Uint8Array {
  assertLength(ephemeralPublicKey, ED25519_PUBLIC_KEY_LENGTH, 'ephemeral public key');
  return contractIdFromDeployer(networkPassphrase, deployer, ephemeralPublicKey);
}

/** The same as a `C…` address. */
export function deployedAccountAddress(
  networkPassphrase: string,
  deployer: string,
  ephemeralPublicKey: Uint8Array,
): string {
  return encodeContractAddress(deployedAccountContractId(networkPassphrase, deployer, ephemeralPublicKey));
}
