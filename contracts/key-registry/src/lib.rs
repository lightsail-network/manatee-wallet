//! # Manatee key registry
//!
//! Keeps public keys under their SHA-256 hash. A smart account's signer
//! holds only the hash of a key that is too large for its `key_data`, such
//! as a passkey's ML-DSA key; a device that has the passkey but not the key
//! (WebAuthn does not hand the public key back after creation) reads it
//! here, then checks the hash itself.
//!
//! - Anyone can register any bytes up to [`MAX_KEY_LEN`], with no
//!   authorization: a hash can only ever hold the bytes that hash to it, so
//!   there is nothing to protect.
//! - Each key is its own ledger entry, so nobody can fill a shared
//!   collection and lock others out.
//! - Nothing is ever replaced or removed. Registering the same bytes again
//!   changes nothing.
//! - An entry lives as long as the network gives a new entry. Anyone can
//!   extend it, or restore it once archived, without this contract; an
//!   archived entry can still be read through an RPC.
//!
//! No administrator, no upgrade.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, Bytes, BytesN, Env,
};

#[cfg(test)]
mod test;

/// The largest key this registry takes. ML-DSA-87, the largest key the
/// wallet uses, is 2592 bytes.
pub const MAX_KEY_LEN: u32 = 4096;

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    /// A key, under its SHA-256 hash.
    Key(BytesN<32>),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum KeyRegistryError {
    /// The key is empty or longer than [`MAX_KEY_LEN`].
    KeyLengthInvalid = 4500,
}

#[contract]
pub struct KeyRegistry;

#[contractimpl]
impl KeyRegistry {
    /// Stores `public_key` under its SHA-256 hash and returns the hash. If
    /// it is already there, nothing changes.
    ///
    /// # Errors
    ///
    /// * [`KeyRegistryError::KeyLengthInvalid`] - `public_key` is empty or
    ///   longer than [`MAX_KEY_LEN`].
    pub fn register(e: Env, public_key: Bytes) -> BytesN<32> {
        if public_key.is_empty() || public_key.len() > MAX_KEY_LEN {
            panic_with_error!(&e, KeyRegistryError::KeyLengthInvalid);
        }
        let hash = e.crypto().sha256(&public_key).to_bytes();
        let key = DataKey::Key(hash.clone());
        let keys = e.storage().persistent();
        if !keys.has(&key) {
            keys.set(&key, &public_key);
        }
        hash
    }

    /// Returns the key whose SHA-256 hash is `hash`, if it was registered.
    pub fn get(e: Env, hash: BytesN<32>) -> Option<Bytes> {
        e.storage().persistent().get(&DataKey::Key(hash))
    }
}
