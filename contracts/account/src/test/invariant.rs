//! Random batches against random accounts. Whatever a batch does:
//!
//! - if it succeeds, its keeper is still there, unchanged apart from its
//!   name, and still signs;
//! - if it fails, the account is exactly as before.
//!
//! The sequences are generated from fixed seeds, so a failure can be
//! reproduced from the seed it reports. `MANATEE_INVARIANT_SEEDS=5000 cargo
//! test -p manatee-account invariant` runs more of them.
extern crate std;

use std::{collections::HashMap, vec::Vec as StdVec};

use ed25519_dalek::SigningKey;
use soroban_sdk::{vec, Address, IntoVal, Map, Symbol};
use stellar_accounts::smart_account::{ContextRule, ContextRuleType, Signer};

use super::{key, name, world, World};
use crate::Op;

/// How many accounts are generated, unless `MANATEE_INVARIANT_SEEDS` says.
const SEEDS: u64 = 60;
const ROUNDS: u32 = 12;
/// Key seeds the generator draws from.
const KEYS: u8 = 12;

/// xorshift64*: small, and the same on every platform.
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }

    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    /// A number in `0..n`.
    fn below(&mut self, n: u32) -> u32 {
        (self.next() % n as u64) as u32
    }

    fn chance(&mut self, percent: u32) -> bool {
        self.below(100) < percent
    }

    fn key(&mut self) -> SigningKey {
        key(1 + self.below(KEYS as u32) as u8)
    }
}

/// The keys of every signer of `rule`. All keys come from small seeds, so
/// each can be found again.
fn keys_of(w: &World, rule: &ContextRule) -> StdVec<SigningKey> {
    let mut by_signer: HashMap<StdVec<u8>, SigningKey> = HashMap::new();
    for seed in 1..=KEYS {
        by_signer.insert(key(seed).verifying_key().as_bytes().to_vec(), key(seed));
    }
    rule.signers
        .iter()
        .map(|signer| match signer {
            Signer::External(verifier, key_data) => {
                assert_eq!(verifier, w.verifier);
                by_signer[&key_data.iter().collect::<StdVec<u8>>()].clone()
            }
            Signer::Delegated(_) => panic!("the generator adds no delegated signers"),
        })
        .collect()
}

/// A rule id: mostly one that exists, sometimes the keeper, sometimes one
/// that does not exist.
fn some_rule(rng: &mut Rng, rules: &[ContextRule], keeper: u32) -> u32 {
    match rng.below(10) {
        0..=2 => keeper,
        3 => rules.len() as u32 + rng.below(5) + 20,
        _ => rules[rng.below(rules.len() as u32) as usize].id,
    }
}

fn some_op(w: &World, rng: &mut Rng, account: &Address, rules: &[ContextRule], keeper: u32) -> Op {
    let rule_id = some_rule(rng, rules, keeper);
    match rng.below(13) {
        0 | 1 => {
            let first = rng.key();
            let second = rng.key();
            let mut keys = std::vec![&first];
            if rng.chance(30) {
                keys.push(&second);
            }
            let context_type = match rng.below(6) {
                0 => ContextRuleType::CallContract(account.clone()),
                1 => ContextRuleType::CallContract(w.target.clone()),
                _ => ContextRuleType::Default,
            };
            let valid_until =
                if rng.chance(25) { Some(w.e.ledger().sequence() + 50) } else { None };
            let threshold = if rng.chance(30) { Some(1 + rng.below(2)) } else { None };
            w.add_rule_with(context_type, "added", valid_until, &keys, threshold)
        }
        2 => Op::RemoveRule(rule_id),
        3 => Op::AddSigner(rule_id, w.signer(&rng.key())),
        4 => Op::RemoveSigner(rule_id, rng.below(KEYS as u32 + 2)),
        5 => w.add_threshold(rule_id, 1 + rng.below(2)),
        6 => Op::RemovePolicy(rule_id, rng.below(2)),
        7 => Op::RenameRule(rule_id, name(&w.e, "renamed")),
        8 => {
            let valid_until =
                if rng.chance(60) { Some(w.e.ledger().sequence() + 50) } else { None };
            Op::SetValidUntil(rule_id, valid_until)
        }
        9 => Op::AddPolicies(rule_id, Map::new(&w.e)),
        // A call to a contract that has nothing to do with the rules.
        10 => Op::Call(
            w.target.clone(),
            Symbol::new(&w.e, "poke"),
            vec![&w.e, account.into_val(&w.e), rng.below(100).into_val(&w.e)],
        ),
        // A call to the threshold policy about some rule: to forget it, or
        // to take another number of signatures from now on.
        _ => {
            let rule = match rules.iter().find(|rule| rule.id == rule_id) {
                Some(rule) => rule.clone(),
                None => rules[rng.below(rules.len() as u32) as usize].clone(),
            };
            if rng.chance(50) {
                Op::Call(
                    w.policy.clone(),
                    Symbol::new(&w.e, "uninstall"),
                    vec![&w.e, rule.into_val(&w.e), account.into_val(&w.e)],
                )
            } else {
                Op::Call(
                    w.policy.clone(),
                    Symbol::new(&w.e, "set_threshold"),
                    vec![
                        &w.e,
                        (1 + rng.below(3)).into_val(&w.e),
                        rule.into_val(&w.e),
                        account.into_val(&w.e),
                    ],
                )
            }
        }
    }
}

fn without_name(w: &World, rule: &ContextRule) -> ContextRule {
    let mut rule = rule.clone();
    rule.name = name(&w.e, "");
    rule
}

fn is_permanent(rule: &ContextRule) -> bool {
    rule.context_type == ContextRuleType::Default && rule.valid_until.is_none()
}

#[test]
fn a_batch_never_costs_the_account_the_key_that_signed_it() {
    let mut succeeded = 0;
    let mut failed = 0;

    let seeds = std::env::var("MANATEE_INVARIANT_SEEDS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(SEEDS);

    for seed in 0..seeds {
        let w = world();
        // A long random batch can cost more than a transaction may. What
        // fits in one is measured on the built account, in the integration
        // tests; here every batch is to run to its end.
        w.e.cost_estimate().budget().reset_unlimited();
        let mut rng = Rng::new(seed);
        let account = w.create(&[
            w.add_rule("manatee#01", &[&key(1)]),
            w.add_rule("manatee#02", &[&key(2)]),
            w.add_rule_with(ContextRuleType::Default, "team", None, &[&key(3), &key(4)], Some(1)),
            w.add_rule_with(
                ContextRuleType::Default,
                "session",
                Some(w.e.ledger().sequence() + 30),
                &[&key(5)],
                None,
            ),
        ]);

        for round in 0..ROUNDS {
            let before = w.rules(&account);
            let at = std::format!("seed {seed}, round {round}");

            // Mostly a rule that may be a keeper, sometimes any rule.
            let permanent: StdVec<&ContextRule> =
                before.iter().filter(|rule| is_permanent(rule)).collect();
            assert!(!permanent.is_empty(), "no permanent rule left at {at}");
            let keeper_rule = if rng.chance(85) {
                permanent[rng.below(permanent.len() as u32) as usize].clone()
            } else {
                before[rng.below(before.len() as u32) as usize].clone()
            };
            let keeper = keeper_rule.id;
            let keys = keys_of(&w, &keeper_rule);
            let keys: StdVec<&SigningKey> = keys.iter().collect();

            let ops: StdVec<Op> = (0..rng.below(6))
                .map(|_| some_op(&w, &mut rng, &account, &before, keeper))
                .collect();

            match w.batch(&account, &ops, keeper, keeper, &keys) {
                Ok(_) => {
                    succeeded += 1;
                    let after = w.rules(&account);
                    let kept = after
                        .iter()
                        .find(|rule| rule.id == keeper)
                        .unwrap_or_else(|| panic!("keeper removed at {at}: {ops:?}"));
                    assert_eq!(
                        without_name(&w, kept),
                        without_name(&w, &keeper_rule),
                        "keeper changed at {at}: {ops:?}"
                    );
                    assert!(is_permanent(kept), "keeper not permanent at {at}");
                    // The same keys sign again.
                    assert!(
                        w.batch(&account, &[], keeper, keeper, &keys).is_ok(),
                        "keeper no longer signs at {at}: {ops:?}"
                    );
                }
                Err(_) => {
                    failed += 1;
                    assert_eq!(w.rules(&account), before, "failed batch left a trace at {at}");
                }
            }

            // Some time passes, so expiring rules do expire.
            w.advance_ledgers(rng.below(15));
        }
    }

    // The generator has to exercise both outcomes to mean anything.
    assert!(succeeded > 100, "only {succeeded} batches succeeded");
    assert!(failed > 100, "only {failed} batches failed");
}
