/**
 * Every constant, length and domain string of `spec/formats.md` (draft v1).
 *
 * Changing any value here changes derived keys or encoded bytes. After the
 * mainnet launch these values are frozen; a new format gets new constants
 * next to the old ones.
 */

/** Section 1: recovery code. */
export const RECOVERY_CODE = {
  wordCount: 24,
  entropyLength: 32,
  /** BIP-39 seed: PBKDF2-HMAC-SHA512 salt ("mnemonic" + empty passphrase). */
  pbkdf2Salt: 'mnemonic',
  pbkdf2Iterations: 2048,
  seedLength: 64,
} as const;

/** Sections 2 and 3: HKDF-SHA-512, empty salt, 32-byte output. */
export const HKDF_OUTPUT_LENGTH = 32;

/** HKDF `info` strings. Hardening and fee infos are prefixes; see derive.ts. */
export const INFO = {
  recoverySigning: 'manatee-wallet/recovery/ml-dsa-87/v1',
  lookup: 'manatee-wallet/recovery/index-ed25519/v1',
  backupFeeSigner: 'manatee-wallet/recovery/fee-signer-ed25519/v1',
  hardeningPrefix: 'manatee-wallet/hardening/ml-dsa-87/v1',
  feePrefix: 'manatee-wallet/fee/ed25519/v1',
} as const;

/** Section 3: the WebAuthn PRF input, and the fee key index in use. */
export const PRF_INPUT = 'manatee-wallet/prf/v1';
export const PRF_OUTPUT_LENGTH = 32;
export const FEE_KEY_INDEX = 0;

/** Section 4: passkey `user.id`. */
export const USER_ID = {
  version: 0x01,
  randomLength: 8,
  length: 41,
} as const;

/** Section 5: signer `key_data`. */
export const KEY_DATA = {
  /** OpenZeppelin `stellar-accounts` limit on `key_data`. */
  maxLength: 256,
  p256PublicKeyLength: 65,
  ed25519PublicKeyLength: 32,
  credentialIdMinLength: 1,
  credentialIdMaxLength: 159,
  mlDsaLayoutVersion: 0x01,
  mlDsaHashLength: 32,
  /** The role byte of an ML-DSA passkey's own key (on the ML-DSA passkey verifier). */
  mlDsaPasskeyRole: 0x03,
  /** An ML-DSA passkey's `key_data` is 68..256 bytes: its credential id 1..189. */
  mlDsaPasskeyCredentialIdMaxLength: 189,
} as const;

export type MlDsaParam = 'ML-DSA-44' | 'ML-DSA-65' | 'ML-DSA-87';
export type MlDsaRole = 'recovery' | 'hardening';

/** The `param` byte of an ML-DSA `key_data`. */
export const ML_DSA_PARAM_BYTE: Readonly<Record<MlDsaParam, number>> = {
  'ML-DSA-44': 0x2c,
  'ML-DSA-65': 0x41,
  'ML-DSA-87': 0x57,
};

/** The `role` byte of an ML-DSA `key_data`. */
export const ML_DSA_ROLE_BYTE: Readonly<Record<MlDsaRole, number>> = {
  recovery: 0x01,
  hardening: 0x02,
};

/** FIPS 204 key and signature sizes, used to recognise a parameter set. */
export const ML_DSA_SIZES: Readonly<
  Record<MlDsaParam, { publicKey: number; secretKey: number; signature: number }>
> = {
  'ML-DSA-44': { publicKey: 1312, secretKey: 2560, signature: 2420 },
  'ML-DSA-65': { publicKey: 1952, secretKey: 4032, signature: 3309 },
  'ML-DSA-87': { publicKey: 2592, secretKey: 4896, signature: 4627 },
};

/** Section 6: the ML-DSA context string, and the message length it signs. */
export const ML_DSA_CONTEXT = 'manatee-wallet/v1';
export const AUTH_DIGEST_LENGTH = 32;

/** Section 7: recovery index registration. */
export const RECOVERY_INDEX_DOMAIN = 'manatee-wallet/recovery-index/v1';

/** Section 8: account creation through the deployer. */
export const DEPLOY_DOMAIN = 'manatee-wallet/deploy/v1';

export const ED25519_PUBLIC_KEY_LENGTH = 32;
export const ED25519_SECRET_KEY_LENGTH = 32;
export const ED25519_SIGNATURE_LENGTH = 64;
export const CONTRACT_ID_LENGTH = 32;
export const WASM_HASH_LENGTH = 32;

/** Stellar network passphrases, for contract address derivation. */
export const NETWORK_PASSPHRASE = {
  mainnet: 'Public Global Stellar Network ; September 2015',
  testnet: 'Test SDF Network ; September 2015',
} as const;

/**
 * Section 12: the P-256 passkey verifier of each network. On mainnet the instance
 * OpenZeppelin deployed; on testnet our own copy of the same code
 * (`e63a030d…`), which comes back with the rest after a testnet reset.
 */
export const P256_VERIFIER = {
  mainnet: 'CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR',
  testnet: 'CCEZKI36QYEIMICPD25KOMEEUSSBAKKGOWBMIFPJR5T7N2SEMKJWVSP6',
} as const;

/** Section 14: the passkey site (WebAuthn RP ID and origin) of each network. */
export const WALLET_SITE = {
  mainnet: { rpId: 'app.manateewallet.com', origin: 'https://app.manateewallet.com' },
  testnet: { rpId: 'testnet.manateewallet.com', origin: 'https://testnet.manateewallet.com' },
} as const;
