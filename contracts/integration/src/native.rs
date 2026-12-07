//! Passkeys whose own key is ML-DSA: the ML-DSA passkey verifier and the
//! key registry, used through the built account as a wallet would.
use soroban_sdk::{testutils::Address as _, Address, Bytes};

use crate::{
    keys::{sha256, MlDsaKey, MlDsaSet, NativePasskey, Passkey, SignerKey},
    world::{account, host_failure, World},
};

/// A wallet whose first passkey is an ML-DSA-87 passkey, created in one
/// transaction: its key registered, its rule, the recovery code and the
/// recovery code's registration.
fn create(w: &World, seed: u8) -> (Address, NativePasskey) {
    let ephemeral = World::ephemeral_key(seed);
    let address = w.address_of(&ephemeral);
    let passkey = NativePasskey::new(seed);
    let recovery = MlDsaKey::recovery(seed);
    let lookup = ed25519_dalek::SigningKey::from_bytes(&[seed ^ 0x55; 32]);
    let ops = [
        w.register_key_op(&passkey.public_key()),
        w.add_rule("manatee#01", &[&passkey]),
        w.add_rule("recovery", &[&recovery]),
        w.register_op(&lookup, &address),
    ];
    assert_eq!(w.deploy(&ephemeral, &ops).unwrap(), address);
    (address, passkey)
}

#[test]
fn a_wallet_with_an_ml_dsa_passkey_pays_and_changes_itself() {
    let w = World::new();
    let (wallet, passkey) = create(&w, 1);
    w.fund(&wallet, 100);
    let friend = Address::generate(&w.e);

    // The key is in the registry, under the hash its rule holds.
    let hash = soroban_sdk::BytesN::from_array(&w.e, &sha256(&passkey.public_key()));
    assert_eq!(w.key_registry().get(&hash), Some(Bytes::from_slice(&w.e, &passkey.public_key())));
    let rule = w.account(&wallet).get_context_rule(&0);
    assert_eq!(rule.signers.get_unchecked(0), passkey.signer(&w));

    // It pays.
    w.pay(&wallet, 0, &[&passkey], &friend, 40).unwrap();
    assert_eq!(w.token().balance(&friend), 40);

    // It runs the account: adds a P-256 passkey, which then pays too.
    let phone = Passkey::new(9);
    w.batch(&wallet, &[w.add_rule("manatee#02", &[&phone])], 0, &[&passkey]).unwrap();
    w.pay(&wallet, 2, &[&phone], &friend, 1).unwrap();
}

#[test]
fn every_parameter_set_signs() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    w.fund(&wallet.address, 100);
    let friend = Address::generate(&w.e);

    for (set, seed) in [(MlDsaSet::L44, 21), (MlDsaSet::L65, 22), (MlDsaSet::L87, 23)] {
        let passkey = NativePasskey::with_set(set, seed);
        // Added by the wallet's P-256 passkey, key and rule in one batch.
        let ops = [w.register_key_op(&passkey.public_key()), w.add_rule("ml-dsa", &[&passkey])];
        let results = w.batch(&wallet.address, &ops, 0, &[&wallet.passkey]).unwrap();
        let rule_id: u32 =
            soroban_sdk::TryFromVal::try_from_val(&w.e, &results.get_unchecked(1)).unwrap();
        w.pay(&wallet.address, rule_id, &[&passkey], &friend, 1).unwrap();
    }
    assert_eq!(w.token().balance(&friend), 3);
}

#[test]
fn another_passkeys_assertion_is_refused() {
    let w = World::new();
    let (wallet, passkey) = create(&w, 1);
    w.fund(&wallet, 100);
    let friend = Address::generate(&w.e);

    // A different ML-DSA passkey signs for rule 0.
    let stranger = NativePasskey::new(2);
    assert_eq!(w.pay(&wallet, 0, &[&stranger], &friend, 1), Err(host_failure()));
    // The right passkey, as signer of the recovery rule: refused too.
    assert_eq!(w.pay(&wallet, 1, &[&passkey], &friend, 1), Err(host_failure()));
    w.pay(&wallet, 0, &[&passkey], &friend, 1).unwrap();
}

#[test]
fn the_same_key_twice_in_a_rule_counts_once() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let passkey = NativePasskey::new(5);
    // The same ML-DSA key with another fee key and credential id.
    let mut twin = NativePasskey::new(5);
    twin.fee_key = [0x11; 32];
    twin.credential_id = vec![0x22; 30];

    let ops = [
        w.register_key_op(&passkey.public_key()),
        w.add_rule_with_threshold("twins", &[&passkey, &twin], Some(2)),
    ];
    assert_eq!(
        w.batch(&wallet.address, &ops, 0, &[&wallet.passkey]),
        Err(soroban_sdk::Error::from_contract_error(3007))
    );
}

#[test]
fn key_data_of_another_shape_cannot_be_added() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let passkey = NativePasskey::new(5);
    let mut key_data = passkey.key_data();
    // The recovery code's role byte on the passkey verifier.
    key_data[34] = 0x01;
    let signer =
        account::Signer::External(w.webauthn_mldsa.clone(), Bytes::from_slice(&w.e, &key_data));
    let op = account::Op::AddRule(
        account::ContextRuleType::Default,
        w.name("bad"),
        None,
        soroban_sdk::vec![&w.e, signer],
        soroban_sdk::Map::new(&w.e),
    );
    assert!(w.batch(&wallet.address, &[op], 0, &[&wallet.passkey]).is_err());
}
