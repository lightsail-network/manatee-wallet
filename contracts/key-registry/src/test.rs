extern crate std;

use sha2::{Digest, Sha256};
use soroban_sdk::{
    testutils::{storage::Persistent as _, Ledger as _},
    Bytes, BytesN, Env, Error,
};

use crate::{DataKey, KeyRegistry, KeyRegistryClient, KeyRegistryError, MAX_KEY_LEN};

fn setup() -> (Env, KeyRegistryClient<'static>) {
    let e = Env::default();
    let id = e.register(KeyRegistry, ());
    let client = KeyRegistryClient::new(&e, &id);
    (e, client)
}

fn hash_of(e: &Env, bytes: &[u8]) -> BytesN<32> {
    BytesN::from_array(e, &Sha256::digest(bytes).into())
}

fn invalid_length() -> Error {
    Error::from_contract_error(KeyRegistryError::KeyLengthInvalid as u32)
}

#[test]
fn stores_a_key_under_its_hash() {
    let (e, client) = setup();
    let key = [0x5Au8; 2592];

    let hash = client.register(&Bytes::from_slice(&e, &key));

    assert_eq!(hash, hash_of(&e, &key));
    assert_eq!(client.get(&hash), Some(Bytes::from_slice(&e, &key)));
}

#[test]
fn knows_nothing_of_a_hash_never_registered() {
    let (e, client) = setup();
    client.register(&Bytes::from_slice(&e, &[1u8; 32]));

    assert_eq!(client.get(&hash_of(&e, &[2u8; 32])), None);
    assert_eq!(client.get(&BytesN::from_array(&e, &[0u8; 32])), None);
}

#[test]
fn registering_the_same_key_again_changes_nothing() {
    let (e, client) = setup();
    let key = Bytes::from_slice(&e, &[3u8; 1312]);
    let hash = client.register(&key);
    let ttl = || {
        e.as_contract(&client.address, || {
            e.storage().persistent().get_ttl(&DataKey::Key(hash.clone()))
        })
    };
    let first = ttl();

    e.ledger().with_mut(|ledger| ledger.sequence_number += 1000);
    assert_eq!(client.register(&key), hash);

    assert_eq!(client.get(&hash), Some(key));
    // Not even its lifetime: extending is for whoever wants to pay.
    assert_eq!(ttl(), first - 1000);
}

#[test]
fn keeps_every_key_apart() {
    let (e, client) = setup();
    let keys: std::vec::Vec<Bytes> =
        (1..=5u8).map(|seed| Bytes::from_slice(&e, &[seed; 1952])).collect();
    let hashes: std::vec::Vec<BytesN<32>> = keys.iter().map(|key| client.register(key)).collect();

    for (key, hash) in keys.iter().zip(&hashes) {
        assert_eq!(client.get(hash).as_ref(), Some(key));
    }
}

#[test]
fn takes_keys_from_one_byte_up_to_the_limit() {
    let (e, client) = setup();
    for len in [1, 32, 2592, MAX_KEY_LEN as usize] {
        let key = std::vec![0xC3u8; len];
        let hash = client.register(&Bytes::from_slice(&e, &key));
        assert_eq!(client.get(&hash).map(|stored| stored.len()), Some(len as u32));
    }
}

#[test]
fn refuses_an_empty_key_or_one_over_the_limit() {
    let (e, client) = setup();
    for len in [0, MAX_KEY_LEN as usize + 1] {
        let key = Bytes::from_slice(&e, &std::vec![1u8; len]);
        assert_eq!(client.try_register(&key), Err(Ok(invalid_length())));
    }
}
