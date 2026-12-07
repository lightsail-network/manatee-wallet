//! What a batch can do, and that it is all or nothing.
extern crate std;

use soroban_sdk::{vec, Address, BytesN, IntoVal, Map, Symbol, TryFromVal, Val, Vec};
use stellar_accounts::smart_account::{ContextRuleType, SmartAccountError};

use super::{
    account_error, as_u32, key, library_error, name, not_authorized, world, TargetClient, World,
};
use crate::{AccountError, Op, MAX_OPS};

/// An account with two plain rules: rule 0 for key 1, rule 1 for key 2.
fn two_rules(w: &World) -> Address {
    w.create(&[w.add_rule("manatee#01", &[&key(1)]), w.add_rule("manatee#02", &[&key(2)])])
}

fn poke(w: &World, account: &Address, value: u32) -> Op {
    Op::Call(
        w.target.clone(),
        Symbol::new(&w.e, "poke"),
        vec![&w.e, account.into_val(&w.e), value.into_val(&w.e)],
    )
}

#[test]
fn an_empty_batch_changes_nothing() {
    let w = world();
    let account = two_rules(&w);
    let before = w.rules(&account);

    let results = w.batch(&account, &[], 0, 0, &[&key(1)]).unwrap();

    assert_eq!(results.len(), 0);
    assert_eq!(w.rules(&account), before);
}

#[test]
fn a_batch_needs_the_accounts_authorization() {
    let w = world();
    let account = two_rules(&w);
    let before = w.rules(&account);

    w.e.set_auths(&[]);
    let ops: Vec<Op> = vec![&w.e, w.add_rule("intruder", &[&key(9)])];
    let result = w.client(&account).try_batch(&ops, &0);

    assert_eq!(super::flatten(result), Err(not_authorized()));
    assert_eq!(w.rules(&account), before);
}

#[test]
fn a_batch_signed_by_a_stranger_fails() {
    let w = world();
    let account = two_rules(&w);

    let result = w.batch(&account, &[w.add_rule("intruder", &[&key(9)])], 0, 0, &[&key(9)]);

    assert_eq!(result, Err(not_authorized()));
    assert_eq!(w.rules(&account).len(), 2);
}

#[test]
fn adds_a_rule_and_returns_its_id() {
    let w = world();
    let account = two_rules(&w);

    let results =
        w.batch(&account, &[w.add_rule("manatee#03", &[&key(3)])], 0, 0, &[&key(1)]).unwrap();

    assert_eq!(results.len(), 1);
    assert_eq!(as_u32(&w.e, results.get_unchecked(0)), 2);
    let rule = w.client(&account).get_context_rule(&2);
    assert_eq!(rule.name, name(&w.e, "manatee#03"));
    assert_eq!(rule.signers, vec![&w.e, w.signer(&key(3))]);
    // The new rule works straight away.
    w.batch(&account, &[], 2, 2, &[&key(3)]).unwrap();
}

#[test]
fn removes_another_rule() {
    let w = world();
    let account = two_rules(&w);

    w.batch(&account, &[Op::RemoveRule(1)], 0, 0, &[&key(1)]).unwrap();

    assert_eq!(w.client(&account).get_context_rules_count(), 1);
    assert_eq!(
        super::flatten(w.client(&account).try_get_context_rule(&1)),
        Err(library_error(SmartAccountError::ContextRuleNotFound))
    );
    // The removed rule's key no longer signs.
    assert_eq!(w.batch(&account, &[], 1, 1, &[&key(2)]), Err(not_authorized()));
}

#[test]
fn adds_and_removes_a_signer_on_another_rule() {
    let w = world();
    let account = two_rules(&w);

    let results =
        w.batch(&account, &[Op::AddSigner(1, w.signer(&key(3)))], 0, 0, &[&key(1)]).unwrap();
    let signer_id = as_u32(&w.e, results.get_unchecked(0));
    assert_eq!(signer_id, w.client(&account).get_signer_id(&w.signer(&key(3))));
    assert_eq!(w.client(&account).get_context_rule(&1).signers.len(), 2);

    // Without a policy, rule 1 now needs both keys.
    assert_eq!(w.batch(&account, &[], 1, 1, &[&key(2)]), Err(not_authorized()));
    w.batch(&account, &[], 1, 1, &[&key(2), &key(3)]).unwrap();

    w.batch(&account, &[Op::RemoveSigner(1, signer_id)], 0, 0, &[&key(1)]).unwrap();
    assert_eq!(w.client(&account).get_context_rule(&1).signers, vec![&w.e, w.signer(&key(2))]);
}

#[test]
fn adds_and_removes_a_policy_on_another_rule() {
    let w = world();
    let account = two_rules(&w);

    let results = w.batch(&account, &[w.add_threshold(1, 1)], 0, 0, &[&key(1)]).unwrap();
    let policy_ids = Vec::<u32>::try_from_val(&w.e, &results.get_unchecked(0)).unwrap();
    assert_eq!(policy_ids.len(), 1);
    let policy_id = policy_ids.get_unchecked(0);
    assert_eq!(policy_id, w.client(&account).get_policy_id(&w.policy));
    assert_eq!(w.client(&account).get_context_rule(&1).policies, vec![&w.e, w.policy.clone()]);

    w.batch(&account, &[Op::RemovePolicy(1, policy_id)], 0, 0, &[&key(1)]).unwrap();
    assert_eq!(w.client(&account).get_context_rule(&1).policies.len(), 0);
}

#[test]
fn renames_a_rule() {
    let w = world();
    let account = two_rules(&w);

    w.batch(&account, &[Op::RenameRule(1, name(&w.e, "office laptop"))], 0, 0, &[&key(1)]).unwrap();

    assert_eq!(w.client(&account).get_context_rule(&1).name, name(&w.e, "office laptop"));
}

#[test]
fn sets_and_clears_the_expiry_of_another_rule() {
    let w = world();
    let account = two_rules(&w);
    let later = w.e.ledger().sequence() + 1000;

    w.batch(&account, &[Op::SetValidUntil(1, Some(later))], 0, 0, &[&key(1)]).unwrap();
    assert_eq!(w.client(&account).get_context_rule(&1).valid_until, Some(later));

    w.batch(&account, &[Op::SetValidUntil(1, None)], 0, 0, &[&key(1)]).unwrap();
    assert_eq!(w.client(&account).get_context_rule(&1).valid_until, None);
}

#[test]
fn calls_another_contract_as_the_account() {
    let w = world();
    let account = two_rules(&w);

    let results = w.batch(&account, &[poke(&w, &account, 41)], 0, 0, &[&key(1)]).unwrap();

    // The target required the account's authorization and got it from being
    // called by the account. The result is what the target returned.
    assert_eq!(as_u32(&w.e, results.get_unchecked(0)), 42);
    assert_eq!(TargetClient::new(&w.e, &w.target).value(), Some(41));
}

#[test]
fn a_call_authorizes_one_level_only() {
    let w = world();
    let account = two_rules(&w);
    let inner = w.e.register(super::Target, ());

    // target.relay calls inner.poke, which requires the account's
    // authorization two calls away from the account.
    let relay = Op::Call(
        w.target.clone(),
        Symbol::new(&w.e, "relay"),
        vec![&w.e, inner.into_val(&w.e), account.into_val(&w.e), 7u32.into_val(&w.e)],
    );

    assert!(w.batch(&account, &[relay], 0, 0, &[&key(1)]).is_err());
    assert_eq!(TargetClient::new(&w.e, &inner).value(), None);
}

#[test]
fn a_called_contract_cannot_call_back() {
    let w = world();
    let account = two_rules(&w);

    let call_back = Op::Call(
        w.target.clone(),
        Symbol::new(&w.e, "call_back"),
        vec![&w.e, account.into_val(&w.e)],
    );

    assert!(w.batch(&account, &[call_back], 0, 0, &[&key(1)]).is_err());
}

#[test]
fn a_call_to_the_account_itself_is_refused() {
    let w = world();
    let account = two_rules(&w);

    let to_self = Op::Call(account.clone(), Symbol::new(&w.e, "version"), vec![&w.e]);

    assert_eq!(
        w.batch(&account, &[to_self], 0, 0, &[&key(1)]),
        Err(account_error(AccountError::CallToSelf))
    );
}

#[test]
fn a_failing_operation_undoes_the_whole_batch() {
    let w = world();
    let account = two_rules(&w);
    let before = w.rules(&account);

    let fail = Op::Call(w.target.clone(), Symbol::new(&w.e, "fail"), vec![&w.e]);
    let ops =
        [w.add_rule("manatee#03", &[&key(3)]), Op::RemoveRule(1), poke(&w, &account, 5), fail];

    assert!(w.batch(&account, &ops, 0, 0, &[&key(1)]).is_err());
    assert_eq!(w.rules(&account), before);
    assert_eq!(TargetClient::new(&w.e, &w.target).value(), None);
}

#[test]
fn an_operation_on_a_missing_rule_undoes_the_whole_batch() {
    let w = world();
    let account = two_rules(&w);
    let before = w.rules(&account);

    let ops = [w.add_rule("manatee#03", &[&key(3)]), Op::RemoveRule(77)];

    assert_eq!(
        w.batch(&account, &ops, 0, 0, &[&key(1)]),
        Err(library_error(SmartAccountError::ContextRuleNotFound))
    );
    assert_eq!(w.rules(&account), before);
}

#[test]
fn adding_no_policies_still_needs_the_rule() {
    let w = world();
    let account = two_rules(&w);
    let none = || Map::<Address, Val>::new(&w.e);

    // To a rule that exists: nothing happens, and there are no ids to return.
    let results = w.batch(&account, &[Op::AddPolicies(1, none())], 0, 0, &[&key(1)]).unwrap();
    assert_eq!(Vec::<u32>::try_from_val(&w.e, &results.get_unchecked(0)).unwrap().len(), 0);

    // To one that does not: an error, as from every other operation.
    assert_eq!(
        w.batch(&account, &[Op::AddPolicies(77, none())], 0, 0, &[&key(1)]),
        Err(library_error(SmartAccountError::ContextRuleNotFound))
    );
    // To the keeper: refused before anything else is looked at.
    assert_eq!(
        w.batch(&account, &[Op::AddPolicies(0, none())], 0, 0, &[&key(1)]),
        Err(account_error(AccountError::KeeperProtected))
    );
}

#[test]
fn takes_up_to_max_ops_operations() {
    let w = world();
    let account = two_rules(&w);

    let rename = Op::RenameRule(1, name(&w.e, "again"));
    let full = std::vec![rename.clone(); MAX_OPS as usize];
    let results = w.batch(&account, &full, 0, 0, &[&key(1)]).unwrap();
    assert_eq!(results.len(), MAX_OPS);

    let too_many = std::vec![rename; MAX_OPS as usize + 1];
    assert_eq!(
        w.batch(&account, &too_many, 0, 0, &[&key(1)]),
        Err(account_error(AccountError::TooManyOps))
    );
}

#[test]
fn replaces_a_recovery_rule_in_one_batch() {
    let w = world();
    // Rule 0 is a passkey, rule 1 the recovery code.
    let account =
        w.create(&[w.add_rule("manatee#01", &[&key(1)]), w.add_rule("recovery", &[&key(2)])]);

    // The new rule, a registration elsewhere, and the old rule's removal.
    let ops = [w.add_rule("recovery", &[&key(3)]), poke(&w, &account, 1), Op::RemoveRule(1)];
    let results = w.batch(&account, &ops, 0, 0, &[&key(1)]).unwrap();

    assert_eq!(as_u32(&w.e, results.get_unchecked(0)), 2);
    let rules = w.rules(&account);
    assert_eq!(rules.len(), 2);
    assert_eq!(rules[1].id, 2);
    assert_eq!(rules[1].signers, vec![&w.e, w.signer(&key(3))]);
    // The old recovery code is dead, the new one works.
    assert_eq!(w.batch(&account, &[], 1, 1, &[&key(2)]), Err(not_authorized()));
    w.batch(&account, &[], 2, 2, &[&key(3)]).unwrap();
}

#[test]
fn builds_a_two_of_three_rule_in_one_batch() {
    let w = world();
    let account = two_rules(&w);

    let threshold_rule = w.add_rule_with(
        ContextRuleType::Default,
        "recovery",
        None,
        &[&key(11), &key(12), &key(13)],
        Some(2),
    );
    let results = w.batch(&account, &[threshold_rule], 0, 0, &[&key(1)]).unwrap();
    let rule_id = as_u32(&w.e, results.get_unchecked(0));
    assert_eq!(rule_id, 2);

    // Any two of the three sign. One alone does not.
    w.batch(&account, &[], rule_id, rule_id, &[&key(11), &key(13)]).unwrap();
    w.batch(&account, &[], rule_id, rule_id, &[&key(12), &key(13)]).unwrap();
    assert_eq!(w.batch(&account, &[], rule_id, rule_id, &[&key(12)]), Err(not_authorized()));
    // And the threshold rule can run the account: it removes a passkey.
    w.batch(&account, &[Op::RemoveRule(1)], rule_id, rule_id, &[&key(11), &key(12)]).unwrap();
    assert_eq!(w.rules(&account).len(), 2);
}

#[test]
fn an_upgrade_to_code_that_is_not_uploaded_fails() {
    let w = world();
    let account = two_rules(&w);
    let before = w.rules(&account);

    let upgrade = Op::Upgrade(BytesN::from_array(&w.e, &[9u8; 32]));

    assert!(w.batch(&account, &[upgrade], 0, 0, &[&key(1)]).is_err());
    assert_eq!(w.rules(&account), before);
}
