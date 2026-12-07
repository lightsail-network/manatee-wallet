//! What a rule can do to the policies it carries. A policy keeps what it
//! knows about a rule in its own contract, where the account's comparison of
//! a keeper before and after a batch does not reach.
extern crate std;

use ed25519_dalek::SigningKey;
use soroban_sdk::{testutils::Address as _, vec, Address, Error, IntoVal, Map, Symbol, Val, Vec};
use stellar_accounts::{
    policies::simple_threshold::SimpleThresholdAccountParams, smart_account::ContextRuleType,
};

use super::{
    account_error, as_u32, invocation, key, not_authorized, world, ThresholdPolicy,
    ThresholdPolicyClient, World,
};
use crate::{AccountError, Op};

/// Rule 0 takes two of three keys, rule 1 a single key. Both are permanent.
fn team_account(w: &World) -> Address {
    w.create(&[
        w.add_rule_with(
            ContextRuleType::Default,
            "team",
            None,
            &[&key(1), &key(2), &key(3)],
            Some(2),
        ),
        w.add_rule("solo", &[&key(4)]),
    ])
}

fn team() -> [SigningKey; 2] {
    [key(1), key(2)]
}

/// The arguments of the policy's `uninstall` for a rule of `account`.
fn uninstall_args(w: &World, account: &Address, rule_id: u32) -> Vec<Val> {
    let rule = w.client(account).get_context_rule(&rule_id);
    vec![&w.e, rule.into_val(&w.e), account.into_val(&w.e)]
}

/// An operation telling the policy to forget a rule of `account`.
fn uninstall(w: &World, account: &Address, rule_id: u32) -> Op {
    Op::Call(w.policy.clone(), Symbol::new(&w.e, "uninstall"), uninstall_args(w, account, rule_id))
}

/// An operation telling the policy how many signatures a rule of `account`
/// takes from now on.
fn set_threshold(w: &World, account: &Address, rule_id: u32, threshold: u32) -> Op {
    let rule = w.client(account).get_context_rule(&rule_id);
    Op::Call(
        w.policy.clone(),
        Symbol::new(&w.e, "set_threshold"),
        vec![&w.e, threshold.into_val(&w.e), rule.into_val(&w.e), account.into_val(&w.e)],
    )
}

/// Calls the policy's `uninstall` for rule 0 of `account` as a transaction
/// of its own, authorized through `rule_id` by `keys`.
fn uninstall_directly(
    w: &World,
    account: &Address,
    rule_id: u32,
    keys: &[&SigningKey],
) -> Result<(), Error> {
    let args = uninstall_args(w, account, 0);
    let root = invocation(
        &w.policy,
        "uninstall",
        std::vec![w.to_scval(args.get_unchecked(0)), w.to_scval(args.get_unchecked(1))],
        std::vec![],
    );
    w.e.set_auths(&[w.entry(account, root, &[rule_id], keys)]);
    match w.e.try_invoke_contract::<(), Error>(&w.policy, &Symbol::new(&w.e, "uninstall"), args) {
        Ok(Ok(())) => Ok(()),
        Err(Ok(error)) => Err(error),
        other => panic!("unexpected outcome: {other:?}"),
    }
}

#[test]
fn a_batch_cannot_call_a_policy_of_its_keeper() {
    let w = world();
    let account = team_account(&w);
    let [first, second] = team();
    let team = [&first, &second];
    let refused = Err(account_error(AccountError::KeeperPolicyCall));

    // Told to forget the rule, the policy would never approve it again.
    let forget = uninstall(&w, &account, 0);
    assert_eq!(w.batch(&account, core::slice::from_ref(&forget), 0, 0, &team), refused);
    // Told to take three signatures, it would turn away the two who signed.
    let raise = set_threshold(&w, &account, 0, 3);
    assert_eq!(w.batch(&account, &[raise], 0, 0, &team), refused);
    // Whatever the function, and wherever in the batch.
    let read = Op::Call(
        w.policy.clone(),
        Symbol::new(&w.e, "get_threshold"),
        vec![&w.e, 0u32.into_val(&w.e), account.into_val(&w.e)],
    );
    assert_eq!(w.batch(&account, &[read], 0, 0, &team), refused);
    let ops = [w.add_rule("spare", &[&key(5)]), forget];
    assert_eq!(w.batch(&account, &ops, 0, 0, &team), refused);

    assert_eq!(w.threshold(&account, 0), 2);
    assert_eq!(w.rules(&account).len(), 2);
    assert!(w.batch(&account, &[], 0, 0, &team).is_ok());

    // Even about another rule that carries the same policy: the account
    // cannot tell what a call to a policy is about.
    let pair =
        w.add_rule_with(ContextRuleType::Default, "pair", None, &[&key(6), &key(7)], Some(1));
    let results = w.batch(&account, &[pair], 0, 0, &team).unwrap();
    let pair = as_u32(&w.e, results.get_unchecked(0));
    let raise = set_threshold(&w, &account, pair, 2);
    assert_eq!(w.batch(&account, core::slice::from_ref(&raise), 0, 0, &team), refused);
    // A rule without that policy does it.
    assert!(w.batch(&account, &[raise], 1, 1, &[&key(4)]).is_ok());
    assert_eq!(w.threshold(&account, pair), 2);
}

#[test]
fn a_batch_can_call_the_policy_of_another_rule() {
    let w = world();
    let account = team_account(&w);
    let [first, second] = team();

    // Signed with the single key, which carries no policy.
    let raise = set_threshold(&w, &account, 0, 3);
    assert!(w.batch(&account, &[raise], 1, 1, &[&key(4)]).is_ok());

    assert_eq!(w.threshold(&account, 0), 3);
    assert_eq!(w.batch(&account, &[], 0, 0, &[&first, &second]), Err(not_authorized()));
    assert!(w.batch(&account, &[], 0, 0, &[&first, &second, &key(3)]).is_ok());

    // It can even make the other rule useless, as it could remove it. Its
    // own rule is the one the account is guaranteed to keep.
    let forget = uninstall(&w, &account, 0);
    assert!(w.batch(&account, &[forget], 1, 1, &[&key(4)]).is_ok());
    assert_eq!(w.batch(&account, &[], 0, 0, &[&first, &second, &key(3)]), Err(not_authorized()));
    assert!(w.batch(&account, &[], 1, 1, &[&key(4)]).is_ok());
}

#[test]
fn a_keeper_with_a_policy_can_call_other_contracts() {
    let w = world();
    let account = team_account(&w);
    let [first, second] = team();
    let team = [&first, &second];

    // Another contract.
    let poke = Op::Call(
        w.target.clone(),
        Symbol::new(&w.e, "poke"),
        vec![&w.e, account.into_val(&w.e), 7u32.into_val(&w.e)],
    );
    let results = w.batch(&account, &[poke], 0, 0, &team).unwrap();
    assert_eq!(as_u32(&w.e, results.get_unchecked(0)), 8);

    // And a policy that is not its own: another contract of the same kind,
    // carried by another rule.
    let other_policy = w.e.register(ThresholdPolicy, ());
    let mut policies: Map<Address, Val> = Map::new(&w.e);
    policies
        .set(other_policy.clone(), SimpleThresholdAccountParams { threshold: 1 }.into_val(&w.e));
    let add = Op::AddRule(
        ContextRuleType::Default,
        super::name(&w.e, "pair"),
        None,
        vec![&w.e, w.signer(&key(6)), w.signer(&key(7))],
        policies,
    );
    let results = w.batch(&account, &[add], 0, 0, &team).unwrap();
    let pair = as_u32(&w.e, results.get_unchecked(0));

    let rule = w.client(&account).get_context_rule(&pair);
    let raise = Op::Call(
        other_policy.clone(),
        Symbol::new(&w.e, "set_threshold"),
        vec![&w.e, 2u32.into_val(&w.e), rule.into_val(&w.e), account.into_val(&w.e)],
    );
    assert!(w.batch(&account, &[raise], 0, 0, &team).is_ok());
    assert_eq!(ThresholdPolicyClient::new(&w.e, &other_policy).get_threshold(&pair, &account), 2);
}

#[test]
fn the_constructor_has_no_keeper_to_guard() {
    let w = world();
    let account = Address::generate(&w.e);
    let mut policies: Map<Address, Val> = Map::new(&w.e);
    policies.set(w.policy.clone(), SimpleThresholdAccountParams { threshold: 1 }.into_val(&w.e));
    let add = Op::AddRule(
        ContextRuleType::Default,
        super::name(&w.e, "pair"),
        None,
        vec![&w.e, w.signer(&key(1)), w.signer(&key(2))],
        policies,
    );
    let read = Op::Call(
        w.policy.clone(),
        Symbol::new(&w.e, "get_threshold"),
        vec![&w.e, 0u32.into_val(&w.e), account.into_val(&w.e)],
    );

    w.create_at(&account, &[add, read]);

    assert_eq!(w.threshold(&account, 0), 1);
}

// What follows is outside a batch, and shows where the account's guarantee
// ends.

#[test]
fn a_rule_cannot_call_its_own_policy_directly() {
    let w = world();
    let account = team_account(&w);
    let [first, second] = team();
    let team = [&first, &second];

    // To authorize the call the account asks the rule's policies, and this
    // policy is already running: the host does not enter a contract twice.
    assert_eq!(uninstall_directly(&w, &account, 0, &team), Err(not_authorized()));

    assert_eq!(w.threshold(&account, 0), 2);
    assert!(w.batch(&account, &[], 0, 0, &team).is_ok());
}

#[test]
fn another_rule_can_call_that_policy_directly() {
    let w = world();
    let account = team_account(&w);
    let [first, second] = team();

    assert_eq!(uninstall_directly(&w, &account, 1, &[&key(4)]), Ok(()));

    assert_eq!(w.batch(&account, &[], 0, 0, &[&first, &second]), Err(not_authorized()));
    assert!(w.batch(&account, &[], 1, 1, &[&key(4)]).is_ok());
}

#[test]
fn through_another_contract_a_rule_can_still_disable_itself() {
    let w = world();
    let account = team_account(&w);
    let [first, second] = team();
    let team = [&first, &second];

    // A contract that takes the account's authorization and then calls the
    // policy for it. The rule's signers approve both calls at once, before
    // the policy runs.
    let inner = uninstall_args(&w, &account, 0);
    let function = Symbol::new(&w.e, "uninstall");
    let root = invocation(
        &w.target,
        "forward",
        std::vec![
            w.to_scval(account.clone()),
            w.to_scval(w.policy.clone()),
            w.to_scval(function.clone()),
            w.to_scval(inner.clone()),
        ],
        std::vec![invocation(
            &w.policy,
            "uninstall",
            std::vec![w.to_scval(inner.get_unchecked(0)), w.to_scval(inner.get_unchecked(1))],
            std::vec![],
        )],
    );
    w.e.set_auths(&[w.entry(&account, root, &[0, 0], &team)]);
    let args: Vec<Val> = vec![
        &w.e,
        account.into_val(&w.e),
        w.policy.into_val(&w.e),
        function.into_val(&w.e),
        inner.into_val(&w.e),
    ];
    let result =
        w.e.try_invoke_contract::<Val, Error>(&w.target, &Symbol::new(&w.e, "forward"), args);
    assert!(matches!(result, Ok(Ok(_))), "{result:?}");

    // The rule is still on the account and can no longer sign. The account
    // did not change, so there was nothing for it to refuse.
    assert_eq!(w.rules(&account).len(), 2);
    assert_eq!(w.batch(&account, &[], 0, 0, &team), Err(not_authorized()));
    assert!(w.batch(&account, &[], 1, 1, &[&key(4)]).is_ok());
}
