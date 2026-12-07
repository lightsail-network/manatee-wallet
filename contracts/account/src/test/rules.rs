//! Reading the rules back.
extern crate std;

use soroban_sdk::Address;
use stellar_accounts::smart_account::{AuthDigestPreimage, SmartAccountError};

use super::{flatten, key, library_error, world, World};
use crate::{Op, MAX_OPS, MAX_PAGE};

/// Rules 0 to 5, then 1 and 4 removed.
fn account_with_gaps(w: &World) -> Address {
    let ops: std::vec::Vec<Op> =
        (0..6u8).map(|i| w.add_rule(&std::format!("rule {i}"), &[&key(i + 1)])).collect();
    let account = w.create(&ops);
    w.batch(&account, &[Op::RemoveRule(1), Op::RemoveRule(4)], 0, 0, &[&key(1)]).unwrap();
    account
}

fn ids(page: &crate::RulePage) -> std::vec::Vec<u32> {
    page.rules.iter().map(|rule| rule.id).collect()
}

#[test]
fn lists_every_rule_and_skips_removed_ones() {
    let w = world();
    let account = account_with_gaps(&w);
    let client = w.client(&account);

    let page = client.get_context_rules(&0, &MAX_PAGE);

    assert_eq!(ids(&page), [0, 2, 3, 5]);
    assert_eq!(page.next_id, 6);
    assert_eq!(page.end_id, 6);
    assert_eq!(client.get_context_rules_count(), 4);
    for rule in page.rules.iter() {
        assert_eq!(rule, client.get_context_rule(&rule.id));
    }
}

#[test]
fn pages_by_id_not_by_rule() {
    let w = world();
    let account = account_with_gaps(&w);
    let client = w.client(&account);

    // Ids 0 and 1: rule 1 is gone.
    let page = client.get_context_rules(&0, &2);
    assert_eq!((ids(&page), page.next_id, page.end_id), (std::vec![0], 2, 6));
    // Ids 2 and 3.
    let page = client.get_context_rules(&2, &2);
    assert_eq!((ids(&page), page.next_id, page.end_id), (std::vec![2, 3], 4, 6));
    // Ids 4 and 5: rule 4 is gone.
    let page = client.get_context_rules(&4, &2);
    assert_eq!((ids(&page), page.next_id, page.end_id), (std::vec![5], 6, 6));
    // A page of one id that was removed is empty, and still moves on.
    let page = client.get_context_rules(&1, &1);
    assert_eq!((ids(&page), page.next_id, page.end_id), (std::vec![], 2, 6));
}

#[test]
fn every_page_size_reads_the_same_rules() {
    let w = world();
    let account = account_with_gaps(&w);
    let client = w.client(&account);
    let all = ids(&client.get_context_rules(&0, &MAX_PAGE));

    for limit in [0u32, 1, 2, 3, 5, 6, 7, 1000, u32::MAX] {
        let mut found = std::vec::Vec::new();
        let mut start = 0;
        let mut calls = 0;
        loop {
            let page = client.get_context_rules(&start, &limit);
            found.extend(ids(&page));
            calls += 1;
            assert!(calls <= 6, "limit {limit} does not finish");
            if page.next_id >= page.end_id {
                break;
            }
            assert!(page.next_id > start, "limit {limit} does not move on");
            start = page.next_id;
        }
        assert_eq!(found, all, "limit {limit}");
    }
}

#[test]
fn starting_past_the_end_returns_nothing() {
    let w = world();
    let account = account_with_gaps(&w);
    let client = w.client(&account);

    for start in [6u32, 7, 1000, u32::MAX] {
        let page = client.get_context_rules(&start, &10);
        assert_eq!((ids(&page), page.next_id, page.end_id), (std::vec![], 6, 6), "start {start}");
    }
}

#[test]
fn one_call_looks_at_no_more_than_max_page_ids() {
    let w = world();
    // Forty rules are more than one transaction can create. The test is
    // about reading them, so it lifts the limits.
    w.e.cost_estimate().budget().reset_unlimited();
    let mut ops: std::vec::Vec<Op> = std::vec::Vec::new();
    for i in 0..MAX_OPS {
        ops.push(w.add_rule(&std::format!("rule {i}"), &[&key((i + 1) as u8)]));
    }
    let account = w.create(&ops);
    let more: std::vec::Vec<Op> = (0..8u32)
        .map(|i| w.add_rule(&std::format!("more {i}"), &[&key((i + 100) as u8)]))
        .collect();
    w.batch(&account, &more, 0, 0, &[&key(1)]).unwrap();
    let client = w.client(&account);

    let page = client.get_context_rules(&0, &1000);
    assert_eq!(page.rules.len(), MAX_PAGE);
    assert_eq!((page.next_id, page.end_id), (MAX_PAGE, MAX_OPS + 8));

    let rest = client.get_context_rules(&page.next_id, &1000);
    assert_eq!(rest.rules.len(), MAX_OPS + 8 - MAX_PAGE);
    assert_eq!((rest.next_id, rest.end_id), (MAX_OPS + 8, MAX_OPS + 8));
    assert_eq!(client.get_context_rules_count(), MAX_OPS + 8);
}

#[test]
fn ids_are_not_reused() {
    let w = world();
    let account = account_with_gaps(&w);
    let client = w.client(&account);

    let results = w.batch(&account, &[w.add_rule("new", &[&key(50)])], 0, 0, &[&key(1)]).unwrap();

    assert_eq!(super::as_u32(&w.e, results.get_unchecked(0)), 6);
    let page = client.get_context_rules(&0, &MAX_PAGE);
    assert_eq!((ids(&page), page.end_id), (std::vec![0, 2, 3, 5, 6], 7));
}

#[test]
fn reads_one_rule_a_signer_and_a_policy_by_id() {
    let w = world();
    let account = account_with_gaps(&w);
    let client = w.client(&account);

    assert_eq!(client.get_context_rule(&2).signers.get_unchecked(0), w.signer(&key(3)));
    assert_eq!(
        flatten(client.try_get_context_rule(&1)),
        Err(library_error(SmartAccountError::ContextRuleNotFound))
    );
    assert_eq!(
        flatten(client.try_get_signer_id(&w.signer(&key(2)))),
        Err(library_error(SmartAccountError::SignerNotFound))
    );
    assert_eq!(
        flatten(client.try_get_policy_id(&w.policy)),
        Err(library_error(SmartAccountError::PolicyNotFound))
    );
}

#[test]
fn computes_the_digest_signers_sign() {
    let w = world();
    let account = account_with_gaps(&w);
    let preimage = AuthDigestPreimage {
        account: account.clone(),
        signature_payload: soroban_sdk::BytesN::from_array(&w.e, &[3u8; 32]),
        context_rule_ids: soroban_sdk::vec![&w.e, 0u32, 2u32],
    };

    use soroban_sdk::xdr::ToXdr;
    let expected = w.e.crypto().sha256(&preimage.clone().to_xdr(&w.e)).to_bytes();

    assert_eq!(w.client(&account).auth_digest(&preimage), expected);
}
