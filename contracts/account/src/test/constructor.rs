//! Creating an account. The constructor runs the same operations as a batch
//! and then checks the result has a rule that can run the account forever.
//!
//! The test environment authorizes everything a constructor does, so what a
//! constructor may call is tested in the integration tests, where accounts
//! are created by the deployer contract as on the network.
extern crate std;

use soroban_sdk::{testutils::Address as _, vec, Address, BytesN, IntoVal, Map, Symbol};
use stellar_accounts::smart_account::ContextRuleType;

use super::{key, name, world, TargetClient};
use crate::{Op, MAX_OPS, VERSION};

#[test]
fn creates_passkey_recovery_and_a_registration_at_once() {
    let w = world();
    let register = Op::Call(w.target.clone(), Symbol::new(&w.e, "value"), vec![&w.e]);

    let account = w.create(&[
        w.add_rule("manatee#01", &[&key(1)]),
        w.add_rule("recovery", &[&key(2)]),
        register,
    ]);

    let rules = w.rules(&account);
    assert_eq!(rules.len(), 2);
    assert_eq!((rules[0].id, rules[0].name.clone()), (0, name(&w.e, "manatee#01")));
    assert_eq!((rules[1].id, rules[1].name.clone()), (1, name(&w.e, "recovery")));
    assert_eq!(w.client(&account).get_context_rules_count(), 2);
    // Both sign from the first moment.
    w.batch(&account, &[], 0, 0, &[&key(1)]).unwrap();
    w.batch(&account, &[], 1, 1, &[&key(2)]).unwrap();
}

#[test]
fn reports_its_version() {
    let w = world();
    let account = w.create(&[w.add_rule("manatee#01", &[&key(1)])]);

    assert_eq!(w.client(&account).version(), VERSION);
    assert_eq!(VERSION, 1);
}

#[test]
fn a_constructor_can_call_another_contract_as_the_account() {
    let w = world();
    // An account's address is known before it is created.
    let account = Address::generate(&w.e);
    let call = Op::Call(
        w.target.clone(),
        Symbol::new(&w.e, "poke"),
        vec![&w.e, account.into_val(&w.e), 3u32.into_val(&w.e)],
    );

    w.create_at(&account, &[w.add_rule("manatee#01", &[&key(1)]), call]);

    assert_eq!(TargetClient::new(&w.e, &w.target).value(), Some(3));
}

#[test]
fn a_threshold_rule_alone_is_enough() {
    let w = world();
    let rule = w.add_rule_with(
        ContextRuleType::Default,
        "team",
        None,
        &[&key(1), &key(2), &key(3)],
        Some(2),
    );

    let account = w.create(&[rule]);

    w.batch(&account, &[], 0, 0, &[&key(1), &key(3)]).unwrap();
}

#[test]
#[should_panic(expected = "#4008")]
fn refuses_to_create_an_account_without_rules() {
    let w = world();
    w.create(&[]);
}

#[test]
#[should_panic(expected = "#4008")]
fn refuses_an_account_whose_only_rule_expires() {
    let w = world();
    let later = w.e.ledger().sequence() + 1000;
    w.create(&[w.add_rule_with(
        ContextRuleType::Default,
        "session",
        Some(later),
        &[&key(1)],
        None,
    )]);
}

#[test]
#[should_panic(expected = "#4008")]
fn refuses_an_account_whose_only_rule_is_limited() {
    let w = world();
    let limited = ContextRuleType::CallContract(w.target.clone());
    w.create(&[w.add_rule_with(limited, "limited", None, &[&key(1)], None)]);
}

#[test]
#[should_panic(expected = "#4008")]
fn refuses_an_account_whose_permanent_rule_is_removed_again() {
    let w = world();
    let later = w.e.ledger().sequence() + 1000;
    w.create(&[
        w.add_rule("manatee#01", &[&key(1)]),
        w.add_rule_with(ContextRuleType::Default, "session", Some(later), &[&key(2)], None),
        Op::RemoveRule(0),
    ]);
}

#[test]
#[should_panic(expected = "#4008")]
fn refuses_an_account_whose_permanent_rule_is_given_an_expiry() {
    let w = world();
    let later = w.e.ledger().sequence() + 1000;
    w.create(&[w.add_rule("manatee#01", &[&key(1)]), Op::SetValidUntil(0, Some(later))]);
}

#[test]
fn a_removed_rule_does_not_matter_if_a_permanent_one_is_left() {
    let w = world();

    let account = w.create(&[
        w.add_rule("draft", &[&key(1)]),
        w.add_rule("manatee#01", &[&key(2)]),
        Op::RemoveRule(0),
    ]);

    let rules = w.rules(&account);
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].id, 1);
}

#[test]
#[should_panic(expected = "#4009")]
fn refuses_an_upgrade_in_the_constructor() {
    let w = world();
    w.create(&[
        w.add_rule("manatee#01", &[&key(1)]),
        Op::Upgrade(BytesN::from_array(&w.e, &[9u8; 32])),
    ]);
}

#[test]
#[should_panic(expected = "#3000")]
fn refuses_no_policies_for_a_rule_that_does_not_exist() {
    let w = world();
    w.create(&[w.add_rule("manatee#01", &[&key(1)]), Op::AddPolicies(5, Map::new(&w.e))]);
}

#[test]
#[should_panic(expected = "#4000")]
fn refuses_too_many_operations() {
    let w = world();
    let mut ops = std::vec![w.add_rule("manatee#01", &[&key(1)])];
    ops.resize(MAX_OPS as usize + 1, Op::RenameRule(0, name(&w.e, "again")));
    w.create(&ops);
}

#[test]
fn takes_max_ops_operations() {
    let w = world();
    let mut ops = std::vec![w.add_rule("manatee#01", &[&key(1)])];
    ops.resize(MAX_OPS as usize, Op::RenameRule(0, name(&w.e, "again")));

    let account = w.create(&ops);

    assert_eq!(w.client(&account).get_context_rule(&0).name, name(&w.e, "again"));
}

#[test]
#[should_panic]
fn a_failing_operation_fails_the_creation() {
    let w = world();
    w.create(&[
        w.add_rule("manatee#01", &[&key(1)]),
        Op::Call(w.target.clone(), Symbol::new(&w.e, "fail"), vec![&w.e]),
    ]);
}
