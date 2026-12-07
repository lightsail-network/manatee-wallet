//! Changing an account as the wallet does, each change one transaction.
use soroban_sdk::{testutils::Address as _, vec, Address, Error, IntoVal, Symbol, Val, Vec};

use crate::{
    keys::{MlDsaKey, Passkey},
    world::{account, host_failure, World},
};

fn error(code: u32) -> Error {
    Error::from_contract_error(code)
}

#[test]
fn replaces_the_recovery_code_in_one_transaction() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let new_recovery = MlDsaKey::recovery(2);
    let new_lookup = ed25519_dalek::SigningKey::from_bytes(&[2u8; 32]);

    // Add the new rule, register it, remove the old rule: all or nothing.
    let ops = [
        w.add_rule("recovery", &[&new_recovery]),
        w.register_op(&new_lookup, &wallet.address),
        account::Op::RemoveRule(1),
    ];
    w.batch(&wallet.address, &ops, 0, &[&wallet.passkey]).unwrap();

    let rules = w.rules(&wallet.address);
    assert_eq!(rules.iter().map(|rule| rule.id).collect::<std::vec::Vec<u32>>(), [0, 2]);
    // The old code no longer signs, the new one does.
    assert_eq!(w.batch(&wallet.address, &[], 1, &[&wallet.recovery]), Err(host_failure()));
    w.batch(&wallet.address, &[], 2, &[&new_recovery]).unwrap();
    // Both lookup keys still lead to the account. The old record stays.
    assert_eq!(w.index().get(&w.public_key(&new_lookup)), Some(wallet.address.clone()));
    assert_eq!(w.index().get(&w.public_key(&wallet.lookup)), Some(wallet.address));
}

#[test]
fn a_replacement_that_cannot_be_registered_changes_nothing() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let other = w.create_wallet(2);
    let new_recovery = MlDsaKey::recovery(3);

    // The lookup key of another wallet is already taken.
    let ops = [
        w.add_rule("recovery", &[&new_recovery]),
        w.register_op(&other.lookup, &wallet.address),
        account::Op::RemoveRule(1),
    ];

    assert!(w.batch(&wallet.address, &ops, 0, &[&wallet.passkey]).is_err());
    assert_eq!(w.rules(&wallet.address).len(), 2);
    w.batch(&wallet.address, &[], 1, &[&wallet.recovery]).unwrap();
}

#[test]
fn adds_a_passkey_and_removes_the_first_from_the_new_device() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let phone = Passkey::new(50);

    w.batch(&wallet.address, &[w.add_rule("manatee#02", &[&phone])], 0, &[&wallet.passkey])
        .unwrap();
    assert_eq!(w.rules(&wallet.address).len(), 3);

    // A device cannot remove its own passkey.
    assert_eq!(
        w.batch(&wallet.address, &[account::Op::RemoveRule(0)], 0, &[&wallet.passkey]),
        Err(error(4003))
    );
    // The other device can.
    w.batch(&wallet.address, &[account::Op::RemoveRule(0)], 2, &[&phone]).unwrap();

    assert_eq!(w.batch(&wallet.address, &[], 0, &[&wallet.passkey]), Err(host_failure()));
    assert_eq!(w.rules(&wallet.address).len(), 2);
}

#[test]
fn renames_a_passkey() {
    let w = World::new();
    let wallet = w.create_wallet(1);

    w.batch(
        &wallet.address,
        &[account::Op::RenameRule(0, w.name("my phone"))],
        0,
        &[&wallet.passkey],
    )
    .unwrap();

    assert_eq!(w.account(&wallet.address).get_context_rule(&0).name, w.name("my phone"));
}

#[test]
fn switches_protection_on_in_two_steps() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    w.fund(&wallet.address, 100);
    let friend = Address::generate(&w.e);
    let hardening = MlDsaKey::hardening(60);

    // Step 1, signed by the plain rule: add the rule with both signers.
    w.batch(
        &wallet.address,
        &[w.add_rule("manatee#01", &[&wallet.passkey, &hardening])],
        0,
        &[&wallet.passkey],
    )
    .unwrap();
    // Step 2, signed by the new rule: remove the plain rule. That it passes
    // proves the new rule works.
    w.batch(&wallet.address, &[account::Op::RemoveRule(0)], 2, &[&wallet.passkey, &hardening])
        .unwrap();

    // From here on the passkey alone moves nothing.
    assert_eq!(w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 1), Err(host_failure()));
    assert_eq!(w.pay(&wallet.address, 2, &[&wallet.passkey], &friend, 1), Err(host_failure()));
    w.pay(&wallet.address, 2, &[&wallet.passkey, &hardening], &friend, 1).unwrap();
}

#[test]
fn a_protection_switch_can_be_abandoned_after_step_one() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let hardening = MlDsaKey::hardening(60);
    w.batch(
        &wallet.address,
        &[w.add_rule("manatee#01", &[&wallet.passkey, &hardening])],
        0,
        &[&wallet.passkey],
    )
    .unwrap();

    // The plain rule is still there and removes the new one.
    w.batch(&wallet.address, &[account::Op::RemoveRule(2)], 0, &[&wallet.passkey]).unwrap();

    let rules = w.rules(&wallet.address);
    assert_eq!(rules.iter().map(|rule| rule.id).collect::<std::vec::Vec<u32>>(), [0, 1]);
    w.batch(&wallet.address, &[], 0, &[&wallet.passkey]).unwrap();
}

#[test]
fn recovers_with_two_of_three_recovery_codes() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    w.fund(&wallet.address, 100);
    let friend = Address::generate(&w.e);
    let (first, second, third) =
        (MlDsaKey::recovery(71), MlDsaKey::recovery(72), MlDsaKey::recovery(73));

    // One transaction turns the single recovery code into two of three.
    let ops = [
        w.add_rule_with_threshold("recovery", &[&first, &second, &third], Some(2)),
        account::Op::RemoveRule(1),
    ];
    w.batch(&wallet.address, &ops, 0, &[&wallet.passkey]).unwrap();

    // Two ML-DSA-87 signatures and the policy fit in one transaction.
    w.pay(&wallet.address, 2, &[&first, &third], &friend, 40).unwrap();
    w.pay(&wallet.address, 2, &[&second, &third], &friend, 40).unwrap();
    assert_eq!(w.pay(&wallet.address, 2, &[&second], &friend, 20), Err(host_failure()));
    assert_eq!(w.token().balance(&friend), 80);

    // The threshold rule can also run the account.
    let phone = Passkey::new(74);
    w.batch(&wallet.address, &[w.add_rule("manatee#02", &[&phone])], 2, &[&first, &second])
        .unwrap();
}

#[test]
fn a_two_of_three_rule_cannot_reach_its_own_policy_from_a_batch() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    w.fund(&wallet.address, 100);
    let friend = Address::generate(&w.e);
    let (first, second, third) =
        (MlDsaKey::recovery(71), MlDsaKey::recovery(72), MlDsaKey::recovery(73));
    let ops = [w.add_rule_with_threshold("recovery", &[&first, &second, &third], Some(2))];
    w.batch(&wallet.address, &ops, 0, &[&wallet.passkey]).unwrap();

    // Signed with two of the three, a batch tells the policy to forget
    // their rule: nobody could sign with it again.
    let rule = w.account(&wallet.address).get_context_rule(&2);
    let forget = account::Op::Call(
        w.policy.clone(),
        Symbol::new(&w.e, "uninstall"),
        vec![&w.e, rule.into_val(&w.e), wallet.address.into_val(&w.e)],
    );
    assert_eq!(
        w.batch(&wallet.address, core::slice::from_ref(&forget), 2, &[&first, &second]),
        Err(error(4010))
    );
    w.pay(&wallet.address, 2, &[&first, &third], &friend, 40).unwrap();
    w.batch(&wallet.address, &[], 2, &[&second, &third]).unwrap();

    // The passkey's rule carries no policy and may: it could remove the
    // rule as well. Then the three codes are worth nothing, the passkey
    // still runs the account.
    w.batch(&wallet.address, &[forget], 0, &[&wallet.passkey]).unwrap();
    assert_eq!(w.pay(&wallet.address, 2, &[&first, &third], &friend, 40), Err(host_failure()));
    w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 40).unwrap();
    assert_eq!(w.token().balance(&friend), 80);
}

#[test]
fn the_same_key_twice_does_not_count_as_two_signers() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let key = MlDsaKey::recovery(71);
    // The same ML-DSA key again, under another suffix.
    let mut twin = MlDsaKey::recovery(71);
    twin.suffix = std::vec![0x01, 0x57, 0x02];

    let ops = [w.add_rule_with_threshold("recovery", &[&key, &twin], Some(2))];

    assert_eq!(w.batch(&wallet.address, &ops, 0, &[&wallet.passkey]), Err(error(3007)));
}

#[test]
fn key_data_longer_than_the_account_allows_is_refused() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let mut long = Passkey::new(5);
    // 65 + 32 + 160 = 257 bytes, one more than the limit.
    long.credential_id = std::vec![1; 160];

    assert_eq!(
        w.batch(&wallet.address, &[w.add_rule("too long", &[&long])], 0, &[&wallet.passkey]),
        Err(error(3013))
    );

    long.credential_id = std::vec![1; 159];
    w.batch(&wallet.address, &[w.add_rule("just fits", &[&long])], 0, &[&wallet.passkey]).unwrap();
    w.batch(&wallet.address, &[], 2, &[&long]).unwrap();
}

#[test]
fn the_lockout_rule_holds_in_the_built_account() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let before = w.rules(&wallet.address);
    let keeper_ops = [
        account::Op::RemoveRule(0),
        account::Op::AddSigner(0, MlDsaKey::hardening(9).signer_for(&w)),
        account::Op::SetValidUntil(0, Some(w.e.ledger().sequence() + 10)),
    ];

    // The keeper cannot be removed or changed.
    for op in keeper_ops {
        assert_eq!(w.batch(&wallet.address, &[op], 0, &[&wallet.passkey]), Err(error(4003)));
    }

    // An operation on a rule that does not exist fails, even one that
    // would have nothing to do.
    let nothing = account::Op::AddPolicies(9, soroban_sdk::Map::new(&w.e));
    assert_eq!(w.batch(&wallet.address, &[nothing], 0, &[&wallet.passkey]), Err(error(3000)));

    // Naming another rule as keeper than the one that signs is refused
    // while authorizing.
    let ops: Vec<account::Op> = Vec::from_slice(&w.e, &[account::Op::RemoveRule(0)]);
    let args: Vec<Val> = vec![&w.e, ops.into_val(&w.e), 1u32.into_val(&w.e)];
    assert_eq!(
        w.call_as(&wallet.address, 0, &[&wallet.passkey], &wallet.address, "batch", args).err(),
        Some(host_failure())
    );

    assert_eq!(w.rules(&wallet.address), before);
}

#[test]
fn a_batch_and_a_payment_cannot_share_an_authorization() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    w.fund(&wallet.address, 100);
    let friend = Address::generate(&w.e);
    let ops: Vec<account::Op> = Vec::from_slice(&w.e, &[]);

    // One entry: the batch, with a transfer below it.
    let transfer = crate::world::invocation(
        &w.token,
        "transfer",
        std::vec![w.to_scval(wallet.address.clone()), w.to_scval(friend), w.to_scval(1i128)],
        std::vec![],
    );
    let root = crate::world::invocation(
        &wallet.address,
        "batch",
        std::vec![w.to_scval(ops.clone()), w.to_scval(0u32)],
        std::vec![transfer],
    );
    w.e.set_auths(&[w.entry(&wallet.address, root, &[0, 0], &[&wallet.passkey])]);

    assert!(w.account(&wallet.address).try_batch(&ops, &0).is_err());
}
