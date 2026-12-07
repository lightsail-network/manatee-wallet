//! Moving money out of an account: the call every wallet makes most.
use soroban_sdk::{testutils::Address as _, Address};

use crate::{
    keys::{MlDsaKey, Passkey, BE, BS, UP, UV},
    world::{host_failure, World},
};

fn funded_wallet(w: &World, seed: u8) -> crate::world::Wallet {
    let wallet = w.create_wallet(seed);
    w.fund(&wallet.address, 1_000);
    wallet
}

#[test]
fn pays_with_a_passkey() {
    let w = World::new();
    let wallet = funded_wallet(&w, 1);
    let friend = Address::generate(&w.e);

    w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 250).unwrap();

    assert_eq!(w.token().balance(&wallet.address), 750);
    assert_eq!(w.token().balance(&friend), 250);
}

#[test]
fn pays_with_the_recovery_code() {
    let w = World::new();
    let wallet = funded_wallet(&w, 1);
    let friend = Address::generate(&w.e);

    w.pay(&wallet.address, 1, &[&wallet.recovery], &friend, 1_000).unwrap();

    assert_eq!(w.token().balance(&wallet.address), 0);
    assert_eq!(w.token().balance(&friend), 1_000);
}

#[test]
fn pays_with_the_newer_credential_type() {
    let w = World::new();
    let wallet = funded_wallet(&w, 1);
    let friend = Address::generate(&w.e);

    // Protocol 28 added credentials whose payload also covers the address
    // that authorizes. The account does not care which kind an entry uses:
    // it signs whatever payload the host derives.
    w.address_v2.set(true);
    w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 250).unwrap();
    w.pay(&wallet.address, 1, &[&wallet.recovery], &friend, 250).unwrap();
    w.batch(&wallet.address, &[], 0, &[&wallet.passkey]).unwrap();

    assert_eq!(w.token().balance(&friend), 500);
}

#[test]
fn a_signature_for_one_credential_type_does_not_pass_as_the_other() {
    let w = World::new();
    let wallet = funded_wallet(&w, 1);
    let friend = Address::generate(&w.e);
    let root = crate::world::invocation(
        &w.token,
        "transfer",
        std::vec![
            w.to_scval(wallet.address.clone()),
            w.to_scval(friend.clone()),
            w.to_scval(100i128)
        ],
        std::vec![],
    );

    // Signed as the older type, then relabelled as the newer one.
    let mut entry = w.entry(&wallet.address, root, &[0], &[&wallet.passkey]);
    let soroban_sdk::xdr::SorobanCredentials::Address(credentials) = entry.credentials.clone()
    else {
        panic!("expected the older credential type");
    };
    entry.credentials = soroban_sdk::xdr::SorobanCredentials::AddressV2(credentials);
    w.e.set_auths(&[entry]);

    assert!(w.token().try_transfer(&wallet.address, &friend, &100).is_err());
    assert_eq!(w.token().balance(&friend), 0);
}

#[test]
fn a_key_of_another_wallet_cannot_pay() {
    let w = World::new();
    let wallet = funded_wallet(&w, 1);
    let other = funded_wallet(&w, 2);
    let thief = Address::generate(&w.e);

    assert_eq!(w.pay(&wallet.address, 0, &[&other.passkey], &thief, 250), Err(host_failure()));
    assert_eq!(w.pay(&wallet.address, 1, &[&other.recovery], &thief, 250), Err(host_failure()));
    assert_eq!(w.token().balance(&wallet.address), 1_000);
}

#[test]
fn a_signature_covers_one_payment_only() {
    let w = World::new();
    let wallet = funded_wallet(&w, 1);
    let friend = Address::generate(&w.e);
    let thief = Address::generate(&w.e);
    let transfer = |to: &Address, amount: i128| {
        crate::world::invocation(
            &w.token,
            "transfer",
            std::vec![
                w.to_scval(wallet.address.clone()),
                w.to_scval(to.clone()),
                w.to_scval(amount)
            ],
            std::vec![],
        )
    };
    let entry = w.entry(&wallet.address, transfer(&friend, 100), &[0], &[&wallet.passkey]);

    // Another recipient, or another amount, is not what was signed.
    w.e.set_auths(std::slice::from_ref(&entry));
    assert!(w.token().try_transfer(&wallet.address, &thief, &100).is_err());
    w.e.set_auths(std::slice::from_ref(&entry));
    assert!(w.token().try_transfer(&wallet.address, &friend, &900).is_err());

    // What was signed goes through, once.
    w.e.set_auths(std::slice::from_ref(&entry));
    w.token().transfer(&wallet.address, &friend, &100);
    w.e.set_auths(&[entry]);
    assert!(w.token().try_transfer(&wallet.address, &friend, &100).is_err());

    assert_eq!(w.token().balance(&wallet.address), 900);
    assert_eq!(w.token().balance(&thief), 0);
}

#[test]
fn a_signature_expires() {
    let w = World::new();
    let wallet = funded_wallet(&w, 1);
    let friend = Address::generate(&w.e);
    let root = crate::world::invocation(
        &w.token,
        "transfer",
        std::vec![
            w.to_scval(wallet.address.clone()),
            w.to_scval(friend.clone()),
            w.to_scval(100i128)
        ],
        std::vec![],
    );
    // Entries made by the test world are valid for 100 ledgers.
    let entry = w.entry(&wallet.address, root, &[0], &[&wallet.passkey]);

    w.advance_ledgers(101);
    w.e.set_auths(&[entry]);

    assert!(w.token().try_transfer(&wallet.address, &friend, &100).is_err());
}

#[test]
fn a_passkey_must_report_presence_and_verification() {
    let w = World::new();
    let wallet = funded_wallet(&w, 1);
    let friend = Address::generate(&w.e);

    // Present but not verified: no PIN, no biometrics.
    wallet.passkey.flags.set(UP | BE | BS);
    assert_eq!(w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 1), Err(host_failure()));
    // Verified but not present.
    wallet.passkey.flags.set(UV | BE | BS);
    assert_eq!(w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 1), Err(host_failure()));

    // A device-bound passkey, neither synced nor eligible, is fine.
    wallet.passkey.flags.set(UP | UV);
    w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 1).unwrap();
}

#[test]
fn a_hardened_passkey_needs_both_signatures() {
    let w = World::new();
    let wallet = funded_wallet(&w, 1);
    let friend = Address::generate(&w.e);
    let hardening = MlDsaKey::hardening(41);
    w.batch(
        &wallet.address,
        &[w.add_rule("manatee#01", &[&wallet.passkey, &hardening])],
        0,
        &[&wallet.passkey],
    )
    .unwrap();

    // Rule 2 holds the passkey and its ML-DSA key. Each alone is refused.
    assert_eq!(w.pay(&wallet.address, 2, &[&wallet.passkey], &friend, 10), Err(host_failure()));
    assert_eq!(w.pay(&wallet.address, 2, &[&hardening], &friend, 10), Err(host_failure()));

    w.pay(&wallet.address, 2, &[&wallet.passkey, &hardening], &friend, 10).unwrap();
    assert_eq!(w.token().balance(&friend), 10);
}

#[test]
fn an_ml_dsa_key_for_another_passkey_does_not_harden_this_one() {
    let w = World::new();
    let wallet = funded_wallet(&w, 1);
    let friend = Address::generate(&w.e);
    let hardening = MlDsaKey::hardening(41);
    let other = MlDsaKey::hardening(42);
    w.batch(
        &wallet.address,
        &[w.add_rule("manatee#01", &[&wallet.passkey, &hardening])],
        0,
        &[&wallet.passkey],
    )
    .unwrap();

    assert_eq!(
        w.pay(&wallet.address, 2, &[&wallet.passkey, &other], &friend, 10),
        Err(host_failure())
    );
    let _ = Passkey::new(9);
}
