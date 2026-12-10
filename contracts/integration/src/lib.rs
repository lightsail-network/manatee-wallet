//! Integration tests: the built Wasm files running together in one ledger,
//! the way they do on the network.
//!
//! - The account, deployer, recovery index and ML-DSA verifier are the files
//!   under `target/wasm32v1-none/release`. Build them first: `make test`
//!   does.
//! - The P-256 passkey verifier is the file OpenZeppelin deployed, see
//!   `fixtures/README.md`.
//! - Accounts are created through the deployer, and every call is authorized
//!   with real signatures: a software passkey for P-256, the `ml-dsa` crate
//!   for ML-DSA. Nothing is mocked.
//! - The test environment enforces the mainnet limits on every call, so a
//!   passing test also fits in a mainnet transaction.
#![cfg(test)]

mod acvp;
mod change;
mod costs;
mod create;
mod keys;
mod ledger;
mod lifetimes;
mod native;
mod pay;
mod upgrade;
mod vectors;
mod webauthn_verifier;
mod world;
