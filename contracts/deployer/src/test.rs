//! Unit tests for the parts that need no deployable code: the digest, the
//! address and the signature check. Deployments themselves are covered in the
//! integration tests, which run the built Wasm files.
extern crate std;

use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{vec, xdr::ToXdr, Address, Bytes, BytesN, Env, IntoVal, Val, Vec};

use crate::{Deployer, DeployerClient, DOMAIN};

fn setup() -> (Env, Address, DeployerClient<'static>) {
    let e = Env::default();
    let id = e.register(Deployer, ());
    let client = DeployerClient::new(&e, &id);
    (e, id, client)
}

fn ephemeral(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

fn public_key(e: &Env, key: &SigningKey) -> BytesN<32> {
    BytesN::from_array(e, &key.verifying_key().to_bytes())
}

fn args(e: &Env) -> Vec<Val> {
    vec![e, 7u32.into_val(e), Bytes::from_slice(e, b"config").into_val(e)]
}

/// What a wallet does off-chain: build the digest and sign it.
fn sign(
    e: &Env,
    key: &SigningKey,
    deployer: &Address,
    wasm_hash: &BytesN<32>,
    constructor_args: &Vec<Val>,
) -> BytesN<64> {
    let args_hash = e.crypto().sha256(&constructor_args.clone().to_xdr(e)).to_array();
    let mut preimage = Bytes::from_slice(e, DOMAIN);
    preimage.append(&deployer.clone().to_xdr(e));
    preimage.extend_from_array(&key.verifying_key().to_bytes());
    preimage.extend_from_array(&wasm_hash.to_array());
    preimage.extend_from_array(&args_hash);
    let digest = e.crypto().sha256(&preimage).to_array();
    BytesN::from_array(e, &key.sign(&digest).to_bytes())
}

#[test]
fn digest_is_domain_deployer_key_code_and_args_hash() {
    let (e, id, client) = setup();
    let key = public_key(&e, &ephemeral(1));
    let wasm_hash = BytesN::from_array(&e, &[5u8; 32]);
    let constructor_args = args(&e);

    let args_hash = e.crypto().sha256(&constructor_args.clone().to_xdr(&e)).to_array();
    let mut preimage = Bytes::from_slice(&e, b"manatee-wallet/deploy/v1");
    preimage.append(&id.clone().to_xdr(&e));
    preimage.extend_from_array(&key.to_array());
    preimage.extend_from_array(&[5u8; 32]);
    preimage.extend_from_array(&args_hash);
    assert_eq!(preimage.len(), 24 + 40 + 32 + 32 + 32);

    assert_eq!(
        client.deployment_digest(&wasm_hash, &key, &constructor_args),
        e.crypto().sha256(&preimage).to_bytes()
    );
}

#[test]
fn digest_changes_with_every_input() {
    let (e, _, client) = setup();
    let other = DeployerClient::new(&e, &e.register(Deployer, ()));
    let key = public_key(&e, &ephemeral(1));
    let wasm_hash = BytesN::from_array(&e, &[5u8; 32]);
    let constructor_args = args(&e);

    let base = client.deployment_digest(&wasm_hash, &key, &constructor_args);

    let other_key = public_key(&e, &ephemeral(2));
    let other_hash = BytesN::from_array(&e, &[6u8; 32]);
    let other_args: Vec<Val> =
        vec![&e, 8u32.into_val(&e), Bytes::from_slice(&e, b"config").into_val(&e)];
    let no_args: Vec<Val> = vec![&e];

    assert_ne!(base, client.deployment_digest(&wasm_hash, &other_key, &constructor_args));
    assert_ne!(base, client.deployment_digest(&other_hash, &key, &constructor_args));
    assert_ne!(base, client.deployment_digest(&wasm_hash, &key, &other_args));
    assert_ne!(base, client.deployment_digest(&wasm_hash, &key, &no_args));
    // The same request for another deployer is another message.
    assert_ne!(base, other.deployment_digest(&wasm_hash, &key, &constructor_args));
}

#[test]
fn address_depends_on_the_deployer_and_the_key_only() {
    let (e, id, client) = setup();
    let other = DeployerClient::new(&e, &e.register(Deployer, ()));
    let key = public_key(&e, &ephemeral(1));
    let other_key = public_key(&e, &ephemeral(2));

    let address = client.address_of(&key);
    assert_eq!(address, client.address_of(&key));
    assert_ne!(address, client.address_of(&other_key));
    assert_ne!(address, other.address_of(&key));

    // It is the address the host derives for a contract created by this
    // contract with the key as salt.
    let expected =
        e.as_contract(&id, || e.deployer().with_current_contract(key.clone()).deployed_address());
    assert_eq!(address, expected);
}

#[test]
fn rejects_a_signature_by_another_key() {
    let (e, id, client) = setup();
    let key = ephemeral(1);
    let attacker = ephemeral(2);
    let wasm_hash = BytesN::from_array(&e, &[5u8; 32]);
    let constructor_args = args(&e);

    // The attacker wants the address of `key` and signs with their own key.
    let signature = sign(&e, &attacker, &id, &wasm_hash, &constructor_args);
    let result =
        client.try_deploy(&wasm_hash, &public_key(&e, &key), &constructor_args, &signature);
    assert!(result.is_err());
}

#[test]
fn rejects_other_code_or_arguments_than_the_signed_ones() {
    let (e, id, client) = setup();
    let key = ephemeral(1);
    let wasm_hash = BytesN::from_array(&e, &[5u8; 32]);
    let constructor_args = args(&e);
    let signature = sign(&e, &key, &id, &wasm_hash, &constructor_args);

    let other_hash = BytesN::from_array(&e, &[6u8; 32]);
    let other_args: Vec<Val> = vec![&e, 8u32.into_val(&e)];

    assert!(client
        .try_deploy(&other_hash, &public_key(&e, &key), &constructor_args, &signature)
        .is_err());
    assert!(client.try_deploy(&wasm_hash, &public_key(&e, &key), &other_args, &signature).is_err());
}

#[test]
fn rejects_a_signature_made_for_another_deployer() {
    let (e, _, client) = setup();
    let other_deployer = e.register(Deployer, ());
    let key = ephemeral(1);
    let wasm_hash = BytesN::from_array(&e, &[5u8; 32]);
    let constructor_args = args(&e);

    let signature = sign(&e, &key, &other_deployer, &wasm_hash, &constructor_args);
    let result =
        client.try_deploy(&wasm_hash, &public_key(&e, &key), &constructor_args, &signature);
    assert!(result.is_err());
}
