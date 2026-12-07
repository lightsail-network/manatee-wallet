//! The rule that keeps an account from locking itself out: a batch is signed
//! with its keeper, and leaves the keeper as it was. These tests submit real
//! authorization entries, as a transaction does.
extern crate std;

use soroban_sdk::{vec, Address};
use stellar_accounts::smart_account::ContextRuleType;

use super::{
    account_error, invocation, key, name, not_authorized, world, Meddle, TargetClient, World,
};
use crate::{AccountError, Op};

/// An account with two plain rules: rule 0 for key 1, rule 1 for key 2.
fn two_rules(w: &World) -> Address {
    w.create(&[w.add_rule("manatee#01", &[&key(1)]), w.add_rule("manatee#02", &[&key(2)])])
}

fn protected() -> soroban_sdk::Error {
    account_error(AccountError::KeeperProtected)
}

#[test]
fn the_keeper_cannot_be_removed() {
    let w = world();
    let account = two_rules(&w);

    assert_eq!(w.batch(&account, &[Op::RemoveRule(0)], 0, 0, &[&key(1)]), Err(protected()));
    assert_eq!(w.rules(&account).len(), 2);
}

#[test]
fn a_key_cannot_remove_itself_even_as_the_last_step() {
    let w = world();
    let account = two_rules(&w);

    // Adding a replacement first does not make it allowed.
    let ops = [w.add_rule("manatee#03", &[&key(3)]), Op::RemoveRule(0)];

    assert_eq!(w.batch(&account, &ops, 0, 0, &[&key(1)]), Err(protected()));
    assert_eq!(w.rules(&account).len(), 2);
}

#[test]
fn the_only_rule_cannot_be_removed() {
    let w = world();
    let account = w.create(&[w.add_rule("manatee#01", &[&key(1)])]);

    assert_eq!(w.batch(&account, &[Op::RemoveRule(0)], 0, 0, &[&key(1)]), Err(protected()));
    w.batch(&account, &[], 0, 0, &[&key(1)]).unwrap();
}

#[test]
fn the_keepers_signers_cannot_change() {
    let w = world();
    let account = two_rules(&w);
    let own_signer = w.client(&account).get_signer_id(&w.signer(&key(1)));

    let add = Op::AddSigner(0, w.signer(&key(9)));
    assert_eq!(w.batch(&account, core::slice::from_ref(&add), 0, 0, &[&key(1)]), Err(protected()));

    // Swapping the signer for a lost key in two steps is the same thing.
    let swap = [add, Op::RemoveSigner(0, own_signer)];
    assert_eq!(w.batch(&account, &swap, 0, 0, &[&key(1)]), Err(protected()));

    assert_eq!(w.client(&account).get_context_rule(&0).signers, vec![&w.e, w.signer(&key(1))]);
}

#[test]
fn the_keepers_policies_cannot_change() {
    let w = world();
    let account = w.create(&[
        w.add_rule_with(ContextRuleType::Default, "team", None, &[&key(1), &key(2)], Some(1)),
        w.add_rule("manatee#02", &[&key(3)]),
    ]);
    let policy_id = w.client(&account).get_policy_id(&w.policy);
    let before = w.rules(&account);

    // Removing the threshold would turn "one of two" into "both".
    let remove = Op::RemovePolicy(0, policy_id);
    assert_eq!(w.batch(&account, &[remove], 0, 0, &[&key(1)]), Err(protected()));

    // A second policy on a keeper without one is refused as well.
    assert_eq!(w.batch(&account, &[w.add_threshold(1, 1)], 1, 1, &[&key(3)]), Err(protected()));

    assert_eq!(w.rules(&account), before);
}

#[test]
fn the_keepers_expiry_cannot_change() {
    let w = world();
    let account = two_rules(&w);
    let soon = w.e.ledger().sequence() + 10;

    let expire = Op::SetValidUntil(0, Some(soon));

    assert_eq!(w.batch(&account, &[expire], 0, 0, &[&key(1)]), Err(protected()));
    assert_eq!(w.client(&account).get_context_rule(&0).valid_until, None);
}

#[test]
fn the_keeper_can_be_renamed() {
    let w = world();
    let account = two_rules(&w);

    w.batch(&account, &[Op::RenameRule(0, name(&w.e, "my phone"))], 0, 0, &[&key(1)]).unwrap();

    assert_eq!(w.client(&account).get_context_rule(&0).name, name(&w.e, "my phone"));
}

#[test]
fn another_rule_can_be_removed_and_changed_freely() {
    let w = world();
    let account = two_rules(&w);
    let soon = w.e.ledger().sequence() + 10;

    let ops =
        [Op::AddSigner(1, w.signer(&key(5))), Op::SetValidUntil(1, Some(soon)), Op::RemoveRule(1)];

    w.batch(&account, &ops, 0, 0, &[&key(1)]).unwrap();
    assert_eq!(w.rules(&account).len(), 1);
}

#[test]
fn the_keeper_must_be_the_rule_that_signed() {
    let w = world();
    let account = two_rules(&w);

    // Key 1 signs with rule 0 but names rule 1 as keeper, to be allowed to
    // remove rule 0.
    assert_eq!(w.batch(&account, &[Op::RemoveRule(0)], 1, 0, &[&key(1)]), Err(not_authorized()));
    assert_eq!(w.batch(&account, &[], 1, 0, &[&key(1)]), Err(not_authorized()));
    assert_eq!(w.rules(&account).len(), 2);
}

#[test]
fn a_rule_that_expires_cannot_be_a_keeper() {
    let w = world();
    let later = w.e.ledger().sequence() + 1000;
    let account = w.create(&[
        w.add_rule("manatee#01", &[&key(1)]),
        w.add_rule_with(ContextRuleType::Default, "session", Some(later), &[&key(2)], None),
    ]);

    // The session key is valid, and still may not run a batch.
    assert_eq!(w.batch(&account, &[], 1, 1, &[&key(2)]), Err(not_authorized()));
    assert_eq!(
        w.batch(&account, &[w.add_rule("mine", &[&key(2)])], 1, 1, &[&key(2)]),
        Err(not_authorized())
    );
    assert_eq!(w.rules(&account).len(), 2);
}

#[test]
fn a_rule_limited_to_one_contract_cannot_be_a_keeper() {
    let w = world();
    let account = w.create(&[w.add_rule("manatee#01", &[&key(1)])]);
    // A rule limited to calls to the account itself: the nearest a limited
    // rule can come to running a batch.
    let limited = w.add_rule_with(
        ContextRuleType::CallContract(account.clone()),
        "self only",
        None,
        &[&key(2)],
        None,
    );
    w.batch(&account, &[limited], 0, 0, &[&key(1)]).unwrap();

    assert_eq!(w.batch(&account, &[], 1, 1, &[&key(2)]), Err(not_authorized()));
    assert_eq!(w.batch(&account, &[Op::RemoveRule(0)], 1, 1, &[&key(2)]), Err(not_authorized()));
    assert_eq!(w.rules(&account).len(), 2);
}

#[test]
fn a_keeper_that_does_not_exist_is_refused() {
    let w = world();
    let account = two_rules(&w);

    assert_eq!(w.batch(&account, &[], 7, 7, &[&key(1)]), Err(not_authorized()));
    assert_eq!(w.batch(&account, &[], 7, 0, &[&key(1)]), Err(not_authorized()));
}

#[test]
fn a_batch_and_another_call_in_one_authorization_are_refused() {
    let w = world();
    let account = two_rules(&w);
    let ops = soroban_sdk::Vec::from_slice(&w.e, &[w.add_rule("manatee#03", &[&key(3)])]);

    // One authorization whose tree is the batch plus a call to the target.
    let poke = invocation(
        &w.target,
        "poke",
        std::vec![w.to_scval(account.clone()), w.to_scval(5u32)],
        std::vec![],
    );
    let mut root = w.batch_invocation(&account, &ops, 0);
    root.sub_invocations = std::vec![poke].try_into().unwrap();

    w.e.set_auths(&[w.entry(&account, root, &[0, 0], &[&key(1)])]);
    let result = super::flatten(w.client(&account).try_batch(&ops, &0));

    assert_eq!(result, Err(not_authorized()));
    assert_eq!(w.rules(&account).len(), 2);
}

/// The attack the "alone" rule exists for. Two batches are approved by one
/// authorization, each with its own keeper. The first makes the second's
/// keeper useless, the second removes the first's keeper: the account would
/// be left with a rule nobody can sign for.
fn mutual_removal(w: &World) -> (soroban_sdk::Vec<Op>, soroban_sdk::Vec<Op>) {
    let lost_key = key(99);
    let first = soroban_sdk::Vec::from_slice(&w.e, &[Op::AddSigner(1, w.signer(&lost_key))]);
    let second = soroban_sdk::Vec::from_slice(&w.e, &[Op::RemoveRule(0)]);
    (first, second)
}

fn two_batches_args(
    w: &World,
    account: &Address,
    first: &soroban_sdk::Vec<Op>,
    second: &soroban_sdk::Vec<Op>,
) -> std::vec::Vec<soroban_sdk::xdr::ScVal> {
    std::vec![
        w.to_scval(account.clone()),
        w.to_scval(first.clone()),
        w.to_scval(0u32),
        w.to_scval(second.clone()),
        w.to_scval(1u32),
    ]
}

#[test]
fn two_batches_in_one_authorization_are_refused() {
    let w = world();
    let account = two_rules(&w);
    let before = w.rules(&account);
    let (first, second) = mutual_removal(&w);

    // One authorization: the target's call, with both batches below it.
    let root = invocation(
        &w.target,
        "two_batches_with_auth",
        two_batches_args(&w, &account, &first, &second),
        std::vec![
            w.batch_invocation(&account, &first, 0),
            w.batch_invocation(&account, &second, 1),
        ],
    );
    w.e.set_auths(&[w.entry(&account, root, &[0, 0, 1], &[&key(1), &key(2)])]);

    let result = super::flatten(
        TargetClient::new(&w.e, &w.target)
            .try_two_batches_with_auth(&account, &first, &0, &second, &1),
    );

    assert_eq!(result, Err(not_authorized()));
    assert_eq!(w.rules(&account), before);
}

#[test]
fn batches_below_an_authorized_call_cannot_bring_their_own_authorizations() {
    let w = world();
    let account = two_rules(&w);
    let before = w.rules(&account);
    let first = soroban_sdk::Vec::from_slice(&w.e, &[w.add_rule("manatee#03", &[&key(3)])]);
    let second = soroban_sdk::Vec::from_slice(&w.e, &[Op::RenameRule(0, name(&w.e, "renamed"))]);

    // The target's call is authorized by the account, so the host wants the
    // batches inside it to be part of that same authorization. Separate
    // ones are not accepted, however harmless the batches are.
    let target_call = invocation(
        &w.target,
        "two_batches_with_auth",
        two_batches_args(&w, &account, &first, &second),
        std::vec![],
    );
    w.e.set_auths(&[
        w.entry(&account, target_call, &[0], &[&key(1)]),
        w.entry(&account, w.batch_invocation(&account, &first, 0), &[0], &[&key(1)]),
        w.entry(&account, w.batch_invocation(&account, &second, 1), &[1], &[&key(2)]),
    ]);

    let result = super::flatten(
        TargetClient::new(&w.e, &w.target)
            .try_two_batches_with_auth(&account, &first, &0, &second, &1),
    );

    assert_eq!(result, Err(not_authorized()));
    assert_eq!(w.rules(&account), before);
}

#[test]
fn two_batches_authorized_separately_cannot_disable_each_others_keeper() {
    let w = world();
    let account = two_rules(&w);
    let before = w.rules(&account);
    let (first, second) = mutual_removal(&w);

    // Two authorizations, each a batch alone. Each is checked when its
    // batch starts, so the second is checked against rule 1 as the first
    // batch left it, and key 2 alone no longer satisfies that rule.
    w.e.set_auths(&[
        w.entry(&account, w.batch_invocation(&account, &first, 0), &[0], &[&key(1)]),
        w.entry(&account, w.batch_invocation(&account, &second, 1), &[1], &[&key(2)]),
    ]);

    let result = super::flatten(
        TargetClient::new(&w.e, &w.target).try_two_batches(&account, &first, &0, &second, &1),
    );

    assert_eq!(result, Err(not_authorized()));
    assert_eq!(w.rules(&account), before);
}

#[test]
fn two_harmless_batches_authorized_separately_both_run() {
    let w = world();
    let account = two_rules(&w);
    let first = soroban_sdk::Vec::from_slice(&w.e, &[w.add_rule("manatee#03", &[&key(3)])]);
    let second = soroban_sdk::Vec::from_slice(&w.e, &[Op::RenameRule(0, name(&w.e, "renamed"))]);

    w.e.set_auths(&[
        w.entry(&account, w.batch_invocation(&account, &first, 0), &[0], &[&key(1)]),
        w.entry(&account, w.batch_invocation(&account, &second, 1), &[1], &[&key(2)]),
    ]);

    TargetClient::new(&w.e, &w.target).two_batches(&account, &first, &0, &second, &1);

    assert_eq!(w.rules(&account).len(), 3);
    assert_eq!(w.client(&account).get_context_rule(&0).name, name(&w.e, "renamed"));
}

#[test]
fn a_batch_reached_through_another_contract_follows_the_same_rules() {
    let w = world();
    let account = two_rules(&w);
    let ops = soroban_sdk::Vec::from_slice(&w.e, &[Op::RemoveRule(0)]);

    // The batch is called by the target, not by the transaction. Its
    // authorization is still a call to the account, alone.
    w.e.set_auths(&[w.entry(&account, w.batch_invocation(&account, &ops, 1), &[1], &[&key(2)])]);
    TargetClient::new(&w.e, &w.target).one_batch(&account, &ops, &1);
    assert_eq!(w.rules(&account).len(), 1);

    // And the keeper is protected the same way.
    let ops = soroban_sdk::Vec::from_slice(&w.e, &[Op::RemoveRule(1)]);
    w.e.set_auths(&[w.entry(&account, w.batch_invocation(&account, &ops, 1), &[1], &[&key(2)])]);
    let result =
        super::flatten(TargetClient::new(&w.e, &w.target).try_one_batch(&account, &ops, &1));
    assert!(result.is_err());
    assert_eq!(w.rules(&account).len(), 1);
}

#[test]
fn an_authorization_is_good_for_one_batch_only() {
    let w = world();
    let account = two_rules(&w);
    let ops = soroban_sdk::Vec::from_slice(&w.e, &[w.add_rule("manatee#03", &[&key(3)])]);

    let entry = w.entry(&account, w.batch_invocation(&account, &ops, 0), &[0], &[&key(1)]);
    w.e.set_auths(core::slice::from_ref(&entry));
    w.client(&account).batch(&ops, &0);

    // Submitting the same signed authorization again does nothing.
    w.e.set_auths(&[entry]);
    assert!(w.client(&account).try_batch(&ops, &0).is_err());
    assert_eq!(w.rules(&account).len(), 3);
}

// No operation can touch the keeper, so the account's last check, comparing
// the keeper after the batch with the keeper before it, has nothing to
// catch. These tests give it something: a policy that rewrites the account's
// rules while a batch installs it, as only the test environment allows.

fn changed() -> soroban_sdk::Error {
    account_error(AccountError::KeeperChanged)
}

#[test]
fn a_keeper_removed_behind_the_batch_is_noticed() {
    let w = world();
    let account = two_rules(&w);
    let before = w.rules(&account);

    let ops = [w.meddle(Meddle::Remove(0), &key(9))];

    assert_eq!(w.batch(&account, &ops, 0, 0, &[&key(1)]), Err(changed()));
    assert_eq!(w.rules(&account), before);
}

#[test]
fn a_keeper_changed_behind_the_batch_is_noticed() {
    let w = world();
    let account = two_rules(&w);
    let before = w.rules(&account);

    // Given an expiry, the keeper would stop working later.
    let expire = [w.meddle(Meddle::Expire(0), &key(9))];
    assert_eq!(w.batch(&account, &expire, 0, 0, &[&key(1)]), Err(changed()));
    // Given another signer, it would need a signature its owner cannot make.
    let add = [w.meddle(Meddle::AddSigner(0, w.signer(&key(8))), &key(9))];
    assert_eq!(w.batch(&account, &add, 0, 0, &[&key(1)]), Err(changed()));

    assert_eq!(w.rules(&account), before);
}

#[test]
fn another_rule_changed_behind_the_batch_is_not_the_accounts_concern() {
    let w = world();
    let account = two_rules(&w);

    // Only the keeper is compared: these are things a batch may do anyway.
    let ops = [w.meddle(Meddle::Remove(1), &key(9))];
    w.batch(&account, &ops, 0, 0, &[&key(1)]).unwrap();
    assert_eq!(w.rules(&account).iter().map(|rule| rule.id).collect::<std::vec::Vec<_>>(), [0, 2]);

    // And a new name for the keeper is no change.
    let ops = [w.meddle(Meddle::Rename(0), &key(9))];
    w.batch(&account, &ops, 0, 0, &[&key(1)]).unwrap();
    assert_eq!(w.client(&account).get_context_rule(&0).name, name(&w.e, "meddled"));
    w.batch(&account, &[], 0, 0, &[&key(1)]).unwrap();
}
