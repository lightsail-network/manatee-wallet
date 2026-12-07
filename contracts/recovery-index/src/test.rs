extern crate std;

use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{storage::Persistent as _, Address as _, Ledger as _},
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, Error,
};

use crate::{DataKey, RecoveryIndex, RecoveryIndexClient, RecoveryIndexError, DOMAIN};

fn setup() -> (Env, Address, RecoveryIndexClient<'static>) {
    let e = Env::default();
    let id = e.register(RecoveryIndex, ());
    let client = RecoveryIndexClient::new(&e, &id);
    (e, id, client)
}

fn lookup_key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

fn public_key(e: &Env, key: &SigningKey) -> BytesN<32> {
    BytesN::from_array(e, &key.verifying_key().to_bytes())
}

/// What a wallet does off-chain: build the digest and sign it.
fn sign(e: &Env, key: &SigningKey, index: &Address, account: &Address) -> BytesN<64> {
    let mut preimage = Bytes::from_slice(e, DOMAIN);
    preimage.append(&index.clone().to_xdr(e));
    preimage.append(&account.clone().to_xdr(e));
    let digest = e.crypto().sha256(&preimage).to_array();
    BytesN::from_array(e, &key.sign(&digest).to_bytes())
}

fn already_registered() -> Error {
    Error::from_contract_error(RecoveryIndexError::AlreadyRegistered as u32)
}

#[test]
fn registers_and_reads_back() {
    let (e, id, client) = setup();
    let key = lookup_key(1);
    let account = Address::generate(&e);

    assert_eq!(client.get(&public_key(&e, &key)), None);

    // No authorization is mocked: anyone can submit a registration.
    client.register(&public_key(&e, &key), &account, &sign(&e, &key, &id, &account));

    assert_eq!(client.get(&public_key(&e, &key)), Some(account));
    assert_eq!(e.auths(), std::vec![]);
}

#[test]
fn digest_is_domain_then_index_then_account() {
    let (e, id, client) = setup();
    let account = Address::generate(&e);

    let mut preimage = Bytes::from_slice(&e, b"manatee-wallet/recovery-index/v1");
    preimage.append(&id.clone().to_xdr(&e));
    preimage.append(&account.clone().to_xdr(&e));
    // A contract address is 40 bytes as an ScVal: two 4-byte discriminants
    // and the 32-byte id.
    assert_eq!(preimage.len(), 32 + 40 + 40);

    assert_eq!(client.registration_digest(&account), e.crypto().sha256(&preimage).to_bytes());
}

#[test]
fn registering_the_same_pair_again_changes_nothing() {
    let (e, id, client) = setup();
    let key = lookup_key(1);
    let account = Address::generate(&e);
    let signature = sign(&e, &key, &id, &account);

    client.register(&public_key(&e, &key), &account, &signature);
    client.register(&public_key(&e, &key), &account, &signature);

    assert_eq!(client.get(&public_key(&e, &key)), Some(account));
}

#[test]
fn a_lookup_key_cannot_be_moved_to_another_account() {
    let (e, id, client) = setup();
    let key = lookup_key(1);
    let first = Address::generate(&e);
    let second = Address::generate(&e);

    client.register(&public_key(&e, &key), &first, &sign(&e, &key, &id, &first));

    // Even the lookup key's owner cannot overwrite a record.
    let result = client.try_register(&public_key(&e, &key), &second, &sign(&e, &key, &id, &second));
    assert_eq!(result, Err(Ok(already_registered())));
    assert_eq!(client.get(&public_key(&e, &key)), Some(first));
}

#[test]
fn rejects_a_signature_by_another_key() {
    let (e, id, client) = setup();
    let key = lookup_key(1);
    let attacker = lookup_key(2);
    let account = Address::generate(&e);

    let result =
        client.try_register(&public_key(&e, &key), &account, &sign(&e, &attacker, &id, &account));
    assert!(result.is_err());
    assert_eq!(client.get(&public_key(&e, &key)), None);
}

#[test]
fn rejects_a_signature_for_another_account() {
    let (e, id, client) = setup();
    let key = lookup_key(1);
    let signed_for = Address::generate(&e);
    let attacker_account = Address::generate(&e);

    // Somebody takes a real registration and swaps the account.
    let result = client.try_register(
        &public_key(&e, &key),
        &attacker_account,
        &sign(&e, &key, &id, &signed_for),
    );
    assert!(result.is_err());
    assert_eq!(client.get(&public_key(&e, &key)), None);
}

#[test]
fn rejects_a_signature_made_for_another_index() {
    let (e, _, client) = setup();
    let other_index = e.register(RecoveryIndex, ());
    let key = lookup_key(1);
    let account = Address::generate(&e);

    let result = client.try_register(
        &public_key(&e, &key),
        &account,
        &sign(&e, &key, &other_index, &account),
    );
    assert!(result.is_err());
}

#[test]
fn rejects_a_changed_signature() {
    let (e, id, client) = setup();
    let key = lookup_key(1);
    let account = Address::generate(&e);
    let mut bytes = sign(&e, &key, &id, &account).to_array();
    bytes[10] ^= 1;

    let result =
        client.try_register(&public_key(&e, &key), &account, &BytesN::from_array(&e, &bytes));
    assert!(result.is_err());
}

#[test]
fn many_lookup_keys_can_point_to_one_account() {
    let (e, id, client) = setup();
    let account = Address::generate(&e);

    for seed in 1..=3u8 {
        let key = lookup_key(seed);
        client.register(&public_key(&e, &key), &account, &sign(&e, &key, &id, &account));
    }
    for seed in 1..=3u8 {
        assert_eq!(client.get(&public_key(&e, &lookup_key(seed))), Some(account.clone()));
    }
}

#[test]
fn a_record_lives_as_long_as_the_network_allows() {
    let (e, id, client) = setup();
    let key = lookup_key(1);
    let account = Address::generate(&e);
    let signature = sign(&e, &key, &id, &account);
    let record = DataKey::Record(public_key(&e, &key));

    client.register(&public_key(&e, &key), &account, &signature);
    let max_ttl = e.as_contract(&id, || e.storage().max_ttl());
    let ttl = e.as_contract(&id, || e.storage().persistent().get_ttl(&record));
    assert_eq!(ttl, max_ttl);

    // Time passes, then anyone submits the same registration again.
    e.ledger().with_mut(|ledger| ledger.sequence_number += 100_000);
    let ttl = e.as_contract(&id, || e.storage().persistent().get_ttl(&record));
    assert_eq!(ttl, max_ttl - 100_000);

    client.register(&public_key(&e, &key), &account, &signature);
    let ttl = e.as_contract(&id, || e.storage().persistent().get_ttl(&record));
    assert_eq!(ttl, max_ttl);
}
