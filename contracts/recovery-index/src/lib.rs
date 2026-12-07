//! # Manatee recovery index
//!
//! Records which account a 32-byte lookup key belongs to. A wallet derives
//! the lookup key from its recovery code, so the recovery code alone is
//! enough to find the wallet's address.
//!
//! The lookup key is an Ed25519 public key, and a record can only be written
//! with that key's signature over the account it points to. Nobody else can
//! point a lookup key somewhere, and nobody gains anything by submitting a
//! registration before its owner does: the record that results is the same.
//! No authorization from the account is needed, so anyone may submit it.
//!
//! Records are written once. They cannot be changed or removed. Each record
//! is its own ledger entry.
//!
//! The contract has no administrator and no upgrade function.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, xdr::ToXdr, Address,
    Bytes, BytesN, Env,
};

#[cfg(test)]
mod test;

/// Domain separation prefix of the message a lookup key signs.
pub const DOMAIN: &[u8] = b"manatee-wallet/recovery-index/v1";

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// The account registered for a lookup key.
    Record(BytesN<32>),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum RecoveryIndexError {
    /// The lookup key is already registered for another account.
    AlreadyRegistered = 4300,
}

#[contract]
pub struct RecoveryIndex;

#[contractimpl]
impl RecoveryIndex {
    /// Registers `account` for `lookup_key`.
    ///
    /// Registering the same pair again changes nothing and succeeds. Every
    /// successful call extends the record's lifetime to the maximum the
    /// network allows.
    ///
    /// # Arguments
    ///
    /// * `lookup_key` - An Ed25519 public key.
    /// * `account` - The address the lookup key points to.
    /// * `signature` - The lookup key's signature over
    ///   [`Self::registration_digest`] of `account`.
    ///
    /// # Errors
    ///
    /// * [`RecoveryIndexError::AlreadyRegistered`] - the lookup key points to
    ///   another account.
    /// * A host error if the signature does not verify.
    pub fn register(e: Env, lookup_key: BytesN<32>, account: Address, signature: BytesN<64>) {
        let digest: Bytes = digest(&e, &account).into();
        e.crypto().ed25519_verify(&lookup_key, &digest, &signature);

        let key = DataKey::Record(lookup_key);
        let records = e.storage().persistent();
        match records.get::<_, Address>(&key) {
            Some(existing) if existing != account => {
                panic_with_error!(&e, RecoveryIndexError::AlreadyRegistered)
            }
            Some(_) => {}
            None => records.set(&key, &account),
        }

        let max_ttl = e.storage().max_ttl();
        records.extend_ttl(&key, max_ttl, max_ttl);
    }

    /// Returns the account registered for `lookup_key`, if there is one.
    pub fn get(e: Env, lookup_key: BytesN<32>) -> Option<Address> {
        e.storage().persistent().get(&DataKey::Record(lookup_key))
    }

    /// Returns the 32 bytes a lookup key signs to register `account`:
    ///
    /// `sha256(DOMAIN || xdr(this contract's address) || xdr(account))`
    ///
    /// where `xdr` is the XDR encoding of the address as an `ScVal`. The
    /// contract's own address ties a signature to this contract on this
    /// network.
    pub fn registration_digest(e: Env, account: Address) -> BytesN<32> {
        digest(&e, &account)
    }
}

fn digest(e: &Env, account: &Address) -> BytesN<32> {
    let mut preimage = Bytes::from_slice(e, DOMAIN);
    preimage.append(&e.current_contract_address().to_xdr(e));
    preimage.append(&account.clone().to_xdr(e));
    e.crypto().sha256(&preimage).to_bytes()
}
