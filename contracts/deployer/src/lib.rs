//! # Manatee deployer
//!
//! Creates contracts whose address is fixed by a one-time Ed25519 key, before
//! anything else about them is known.
//!
//! The address depends only on the network, this contract's address and the
//! one-time public key. The contract is created with the code and the
//! constructor arguments that key signed, so:
//!
//! - whoever submits the transaction, and whoever pays for it, has no
//!   influence on the address or on what is created there;
//! - nobody can create anything else at that address without the key;
//! - submitting somebody's creation before they do creates exactly the
//!   contract they wanted. Their own transaction then fails, and they find
//!   what they signed already in place.
//!
//! The key is used once and thrown away. It has no power over the contract
//! it created.
//!
//! The deployer knows nothing about what it deploys: the code hash and the
//! constructor arguments are parameters. It has no storage, no administrator
//! and no upgrade function.
#![no_std]

use soroban_sdk::{
    auth::ContractExecutable, contract, contractimpl, xdr::ToXdr, Address, Bytes, BytesN, Env, Val,
    Vec,
};

#[cfg(test)]
mod test;

/// Domain separation prefix of the message a one-time key signs.
pub const DOMAIN: &[u8] = b"manatee-wallet/deploy/v1";

#[contract]
pub struct Deployer;

#[contractimpl]
impl Deployer {
    /// Creates a contract running `wasm_hash` at [`Self::address_of`]
    /// `ephemeral_key`, calls its constructor with `constructor_args` and
    /// returns its address.
    ///
    /// # Arguments
    ///
    /// * `wasm_hash` - Hash of the uploaded code to run.
    /// * `ephemeral_key` - A one-time Ed25519 public key. It fixes the
    ///   address.
    /// * `constructor_args` - Arguments for the new contract's constructor.
    /// * `signature` - The one-time key's signature over
    ///   [`Self::deployment_digest`] of the three arguments above.
    ///
    /// # Errors
    ///
    /// A host error if the signature does not verify, if a contract already
    /// exists at the address, if the code is not uploaded, or if the
    /// constructor fails.
    pub fn deploy(
        e: Env,
        wasm_hash: BytesN<32>,
        ephemeral_key: BytesN<32>,
        constructor_args: Vec<Val>,
        signature: BytesN<64>,
    ) -> Address {
        let digest: Bytes = digest(&e, &wasm_hash, &ephemeral_key, &constructor_args).into();
        e.crypto().ed25519_verify(&ephemeral_key, &digest, &signature);

        e.deployer()
            .with_current_contract(ephemeral_key)
            .deploy_contract(ContractExecutable::Wasm(wasm_hash), constructor_args)
    }

    /// Returns the address [`Self::deploy`] creates a contract at for
    /// `ephemeral_key`, whether or not one exists there yet.
    pub fn address_of(e: Env, ephemeral_key: BytesN<32>) -> Address {
        e.deployer().with_current_contract(ephemeral_key).deployed_address()
    }

    /// Returns the 32 bytes a one-time key signs:
    ///
    /// `sha256(DOMAIN || xdr(this contract's address) || ephemeral_key ||
    /// wasm_hash || sha256(xdr(constructor_args)))`
    ///
    /// where `xdr` is the XDR encoding of the value as an `ScVal`. This
    /// contract's own address ties a signature to this deployer on this
    /// network.
    pub fn deployment_digest(
        e: Env,
        wasm_hash: BytesN<32>,
        ephemeral_key: BytesN<32>,
        constructor_args: Vec<Val>,
    ) -> BytesN<32> {
        digest(&e, &wasm_hash, &ephemeral_key, &constructor_args)
    }
}

fn digest(
    e: &Env,
    wasm_hash: &BytesN<32>,
    ephemeral_key: &BytesN<32>,
    constructor_args: &Vec<Val>,
) -> BytesN<32> {
    let args_hash = e.crypto().sha256(&constructor_args.clone().to_xdr(e)).to_bytes();

    let mut preimage = Bytes::from_slice(e, DOMAIN);
    preimage.append(&e.current_contract_address().to_xdr(e));
    preimage.append(&ephemeral_key.clone().into());
    preimage.append(&wasm_hash.clone().into());
    preimage.append(&args_hash.into());
    e.crypto().sha256(&preimage).to_bytes()
}
