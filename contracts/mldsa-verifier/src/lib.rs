//! # Manatee ML-DSA verifier
//!
//! A stateless signature verifier for smart accounts built on OpenZeppelin
//! `stellar-accounts`. It checks ML-DSA signatures (FIPS 204) with the host
//! functions added by CAP-87, for all three parameter sets.
//!
//! A public key is 1312 to 2592 bytes, more than a signer's `key_data` may
//! hold (256 bytes). So the signer stores only the SHA-256 hash of the public
//! key, and every signature carries the full public key next to it:
//!
//! - `key_data = sha256(public_key) || anything`: only the first 32 bytes are
//!   read, both when verifying and when comparing keys. The rest is for the
//!   wallet.
//! - `sig_data = public_key || signature`: the total length selects the
//!   parameter set.
//!
//! | Parameter set | Public key | Signature | `sig_data` |
//! |---|---|---|---|
//! | ML-DSA-44 | 1312 | 2420 | 3732 |
//! | ML-DSA-65 | 1952 | 3309 | 5261 |
//! | ML-DSA-87 | 2592 | 4627 | 7219 |
//!
//! Signatures must be made with the context string [`CONTEXT`].
//!
//! The contract has no storage, no administrator and no upgrade function.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, panic_with_error, Bytes, BytesN, Env, Vec,
};

#[cfg(test)]
mod test;

/// The FIPS 204 context string. A signature made with any other context,
/// including the empty one, is rejected.
pub const CONTEXT: &[u8] = b"manatee-wallet/v1";

/// Length of the public key hash at the start of `key_data`.
pub const KEY_HASH_LEN: u32 = 32;

const PK_44: u32 = 1312;
const SIG_44: u32 = 2420;
const PK_65: u32 = 1952;
const SIG_65: u32 = 3309;
const PK_87: u32 = 2592;
const SIG_87: u32 = 4627;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum MlDsaVerifierError {
    /// `key_data` is shorter than the 32-byte public key hash.
    KeyDataInvalid = 4100,
    /// `sig_data` is not `public_key || signature` of one parameter set.
    SigDataInvalid = 4101,
    /// The public key in `sig_data` does not hash to the value in `key_data`.
    PublicKeyMismatch = 4102,
}

#[contract]
pub struct MlDsaVerifier;

#[contractimpl]
impl MlDsaVerifier {
    /// Verifies `sig_data` over `hash` for the key committed to by
    /// `key_data`. Returns `true`, or fails: this function never returns
    /// `false`.
    ///
    /// # Arguments
    ///
    /// * `hash` - The message that was signed. Smart accounts pass their
    ///   32-byte authorization digest.
    /// * `key_data` - `sha256(public_key)` followed by any number of bytes,
    ///   which are ignored.
    /// * `sig_data` - `public_key || signature`.
    ///
    /// # Errors
    ///
    /// * [`MlDsaVerifierError::KeyDataInvalid`] - `key_data` is shorter than
    ///   32 bytes.
    /// * [`MlDsaVerifierError::SigDataInvalid`] - the length of `sig_data`
    ///   matches no parameter set.
    /// * [`MlDsaVerifierError::PublicKeyMismatch`] - the public key is not the
    ///   one `key_data` commits to.
    /// * A host error if the signature is malformed or does not verify.
    pub fn verify(e: Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool {
        let key_hash = key_hash(&e, &key_data);
        let context = Bytes::from_slice(&e, CONTEXT);

        match sig_data.len() {
            n if n == PK_44 + SIG_44 => {
                let (pk, sig) = split::<1312, 2420>(&e, &key_hash, &sig_data);
                e.crypto().ml_dsa_44_verify(&pk, &hash, &sig, &context);
            }
            n if n == PK_65 + SIG_65 => {
                let (pk, sig) = split::<1952, 3309>(&e, &key_hash, &sig_data);
                e.crypto().ml_dsa_65_verify(&pk, &hash, &sig, &context);
            }
            n if n == PK_87 + SIG_87 => {
                let (pk, sig) = split::<2592, 4627>(&e, &key_hash, &sig_data);
                e.crypto().ml_dsa_87_verify(&pk, &hash, &sig, &context);
            }
            _ => panic_with_error!(&e, MlDsaVerifierError::SigDataInvalid),
        }

        true
    }

    /// Returns the part of `key_data` that identifies the key: its first 32
    /// bytes. Two `key_data` values that differ only after those bytes are the
    /// same key.
    ///
    /// # Errors
    ///
    /// * [`MlDsaVerifierError::KeyDataInvalid`] - `key_data` is shorter than
    ///   32 bytes.
    pub fn canonicalize_key(e: Env, key_data: Bytes) -> Bytes {
        key_hash(&e, &key_data).into()
    }

    /// [`Self::canonicalize_key`] for several keys, in the same order.
    pub fn batch_canonicalize_key(e: Env, key_data: Vec<Bytes>) -> Vec<Bytes> {
        let mut out = Vec::new(&e);
        for key in key_data.iter() {
            out.push_back(key_hash(&e, &key).into());
        }
        out
    }
}

/// The first 32 bytes of `key_data`.
fn key_hash(e: &Env, key_data: &Bytes) -> BytesN<32> {
    if key_data.len() < KEY_HASH_LEN {
        panic_with_error!(e, MlDsaVerifierError::KeyDataInvalid);
    }
    key_data
        .slice(0..KEY_HASH_LEN)
        .try_into()
        .unwrap_or_else(|_| panic_with_error!(e, MlDsaVerifierError::KeyDataInvalid))
}

/// Splits `sig_data` into a public key of `PK` bytes and a signature of `SIG`
/// bytes, and checks the public key against `key_hash`. The caller has
/// already checked that `sig_data` is `PK + SIG` bytes long.
fn split<const PK: usize, const SIG: usize>(
    e: &Env,
    key_hash: &BytesN<32>,
    sig_data: &Bytes,
) -> (BytesN<PK>, BytesN<SIG>) {
    let public_key = sig_data.slice(0..PK as u32);
    if e.crypto().sha256(&public_key).to_bytes() != *key_hash {
        panic_with_error!(e, MlDsaVerifierError::PublicKeyMismatch);
    }
    let signature = sig_data.slice(PK as u32..);

    let public_key: BytesN<PK> = public_key
        .try_into()
        .unwrap_or_else(|_| panic_with_error!(e, MlDsaVerifierError::SigDataInvalid));
    let signature: BytesN<SIG> = signature
        .try_into()
        .unwrap_or_else(|_| panic_with_error!(e, MlDsaVerifierError::SigDataInvalid));
    (public_key, signature)
}
