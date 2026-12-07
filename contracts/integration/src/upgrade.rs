//! Replacing an account's code. There is no second version of the account
//! yet, so these tests upgrade to the same code, and to another contract's
//! code to show that the code really changes.
use soroban_sdk::{Error, Map, Vec};

use crate::{
    keys::{Passkey, SignerKey},
    world::{account, host_failure, mldsa, World},
};

#[test]
fn an_upgrade_keeps_the_account_and_its_keys() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    w.fund(&wallet.address, 100);
    let before = w.rules(&wallet.address);

    w.batch(
        &wallet.address,
        &[account::Op::Upgrade(w.account_code.clone())],
        0,
        &[&wallet.passkey],
    )
    .unwrap();

    assert_eq!(w.rules(&wallet.address), before);
    assert_eq!(w.token().balance(&wallet.address), 100);
    w.batch(&wallet.address, &[], 0, &[&wallet.passkey]).unwrap();
    w.batch(&wallet.address, &[], 1, &[&wallet.recovery]).unwrap();
}

#[test]
fn an_upgrade_replaces_the_code_after_the_batch() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let other_code = w.e.deployer().upload_contract_wasm(mldsa::WASM);

    // The rename after the upgrade still runs in the old code.
    let ops = [account::Op::Upgrade(other_code), account::Op::RenameRule(0, w.name("last words"))];
    w.batch(&wallet.address, &ops, 0, &[&wallet.passkey]).unwrap();

    // The address now answers as the other contract, and no longer as an
    // account. Upgrading to code that is not an account is how an account
    // is lost: the wallet only ever offers code it knows.
    let as_verifier = mldsa::Client::new(&w.e, &wallet.address);
    let key = soroban_sdk::Bytes::from_array(&w.e, &[7u8; 32]);
    assert_eq!(as_verifier.canonicalize_key(&key), key);
    assert!(w.account(&wallet.address).try_version().is_err());
}

#[test]
fn an_upgrade_to_code_that_is_not_uploaded_fails() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let missing = soroban_sdk::BytesN::from_array(&w.e, &[9u8; 32]);

    assert!(w
        .batch(&wallet.address, &[account::Op::Upgrade(missing)], 0, &[&wallet.passkey])
        .is_err());
    assert_eq!(w.account(&wallet.address).version(), 1);
}

#[test]
fn a_key_that_expires_cannot_upgrade() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let session = Passkey::new(30);
    let mut signers = Vec::new(&w.e);
    signers.push_back(session.signer(&w));
    let expiring = account::Op::AddRule(
        account::ContextRuleType::Default,
        w.name("session"),
        Some(w.e.ledger().sequence() + 1000),
        signers,
        Map::new(&w.e),
    );
    w.batch(&wallet.address, &[expiring], 0, &[&wallet.passkey]).unwrap();

    let upgrade = [account::Op::Upgrade(w.account_code.clone())];

    assert_eq!(w.batch(&wallet.address, &upgrade, 2, &[&session]), Err(host_failure()));
    let _: Option<Error> = None;
}

#[test]
fn an_account_cannot_be_created_with_an_upgrade_in_it() {
    let w = World::new();
    let ephemeral = World::ephemeral_key(1);
    let passkey = Passkey::new(1);

    let ops = [w.add_rule("manatee#01", &[&passkey]), account::Op::Upgrade(w.account_code.clone())];

    assert!(w.deploy(&ephemeral, &ops).is_err());
}
