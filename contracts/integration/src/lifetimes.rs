//! How long ledger entries live, who keeps them alive and what that costs,
//! on a ledger with mainnet's lifetimes and mainnet's rent (see
//! `ledger.rs`). Run with `-- --nocapture` to see the numbers.
//!
//! A new entry lives 120 days. An entry past its lifetime is archived, not
//! lost: the first transaction that needs it brings it back and pays for
//! another 120 days. There are three kinds of entries.
//!
//! - What signing reads, the account's instance and the rule and signers
//!   used: the account and the library extend these to 30 days whenever they
//!   fall below 29. An account in use keeps them alive and pays as it goes.
//! - The account's other entries, such as the recovery rule: nothing extends
//!   them. They are archived after 120 days and restored when needed.
//! - The code every wallet shares, the account's and the verifiers': nothing
//!   extends it either, and the account deliberately does not. Its rent is
//!   charged by the size the code takes in memory, hundreds of times an
//!   account's entries, and restoring it costs more than a wallet's fee
//!   account holds. Somebody has to extend it before it runs out.
use soroban_sdk::{testutils::Address as _, xdr::LedgerKey, xdr::ToXdr, Address, BytesN};

use crate::{
    keys::{sha256, MlDsaKey},
    ledger::{code_key, instance_key, variant_key, xlm, Ledger, DAY},
    world::{
        account, deployer, index, key_registry, mldsa, webauthn, webauthn_mldsa, Wallet, World,
    },
};

/// A new entry's lifetime on mainnet, and what a restored entry is given.
const NEW_ENTRY_DAYS: i64 = 120;
/// What a wallet's fee account keeps for fees, in stroops (1.5 XLM).
const FEE_RESERVE: i64 = 15_000_000;
/// The most rent a payment pays for a wallet in use, in stroops: a day of
/// the account's instance, the rule, its signer and the balances.
const MOST_RENT_IN_USE: i64 = 50_000;

/// The entries of one wallet, and of the contracts it depends on.
struct Keys {
    instance: LedgerKey,
    code: LedgerKey,
    /// Rule 0 and its signer: the passkey.
    passkey_rule: LedgerKey,
    passkey_signer: LedgerKey,
    /// Where the account finds a signer's id. Only adding and removing
    /// signers reads it.
    passkey_lookup: LedgerKey,
    /// Rule 1 and its signer: the recovery code.
    recovery_rule: LedgerKey,
    recovery_signer: LedgerKey,
    recovery_lookup: LedgerKey,
    index_record: LedgerKey,
    p256_code: LedgerKey,
    mldsa_code: LedgerKey,
}

impl Keys {
    fn of(w: &World, wallet: &Wallet) -> Keys {
        let rules = w.rules(&wallet.address);
        let lookup = |rule: &account::ContextRule| {
            let signer = rule.signers.get_unchecked(0).to_xdr(&w.e);
            let hash: BytesN<32> = w.e.crypto().sha256(&signer).to_bytes();
            variant_key(&w.e, &wallet.address, "SignerLookup", hash)
        };
        let signer = |rule: &account::ContextRule| {
            variant_key(&w.e, &wallet.address, "SignerData", rule.signer_ids.get_unchecked(0))
        };
        Keys {
            instance: instance_key(&wallet.address),
            code: code_key(w.account_code.to_array()),
            passkey_rule: variant_key(&w.e, &wallet.address, "ContextRuleData", 0u32),
            passkey_signer: signer(&rules[0]),
            passkey_lookup: lookup(&rules[0]),
            recovery_rule: variant_key(&w.e, &wallet.address, "ContextRuleData", 1u32),
            recovery_signer: signer(&rules[1]),
            recovery_lookup: lookup(&rules[1]),
            index_record: variant_key(&w.e, &w.index, "Record", w.public_key(&wallet.lookup)),
            p256_code: code_key(sha256(webauthn::WASM)),
            mldsa_code: code_key(sha256(mldsa::WASM)),
        }
    }
}

/// Runs `action` and returns the rent it paid, in stroops.
fn rent_of(w: &World, action: impl FnOnce()) -> i64 {
    let before = Ledger::of(&w.e);
    action();
    Ledger::of(&w.e).rent_since(&before)
}

#[test]
fn in_daily_use_a_wallet_keeps_alive_what_signing_reads_and_pays_little() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    w.fund(&wallet.address, 1_000_000);
    let friend = Address::generate(&w.e);
    let keys = Keys::of(&w, &wallet);
    w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 1).unwrap();

    let mut most = 0;
    let mut total = 0;
    for day in 1..=200u32 {
        w.advance_ledgers(DAY);
        // Somebody renews the shared code every two months.
        if day % 60 == 0 {
            w.renew_shared_code(&wallet.address);
        }
        let rent = rent_of(&w, || {
            w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 1).unwrap();
        });
        most = most.max(rent);
        total += rent;
    }
    println!(
        "200 days of one payment a day: rent {:.4} XLM in all, {:.5} XLM at most for a payment",
        xlm(total),
        xlm(most)
    );
    // Half a hundredth of an XLM for a payment at most, half an XLM over
    // more than half a year.
    assert!(most < MOST_RENT_IN_USE, "a payment paid {most} stroops of rent");
    assert!(total < 5_000_000, "200 payments paid {total} stroops of rent");

    let ledger = Ledger::of(&w.e);
    // What signing reads is kept at about 30 days.
    for key in [&keys.instance, &keys.passkey_rule, &keys.passkey_signer] {
        assert!(matches!(ledger.days_left(key), Some(29 | 30)), "{:?}", ledger.days_left(key));
    }
    // What it does not read ran out on day 120, the index record on day 180.
    for key in [
        &keys.passkey_lookup,
        &keys.recovery_rule,
        &keys.recovery_signer,
        &keys.recovery_lookup,
        &keys.index_record,
    ] {
        assert_eq!(ledger.days_left(key), None);
    }
}

#[test]
fn what_was_archived_comes_back_with_the_transaction_that_needs_it() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    w.fund(&wallet.address, 1_000_000);
    let friend = Address::generate(&w.e);
    let keys = Keys::of(&w, &wallet);
    w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 1).unwrap();

    // Nobody touches the wallet for 130 days. All of it is archived.
    w.advance_ledgers(60 * DAY);
    w.renew_shared_code(&wallet.address);
    w.advance_ledgers(70 * DAY);
    let ledger = Ledger::of(&w.e);
    for key in [&keys.instance, &keys.passkey_rule, &keys.recovery_rule, &keys.passkey_lookup] {
        assert_eq!(ledger.days_left(key), None);
    }

    // A payment restores the account, the passkey's rule and the balance.
    let payment = rent_of(&w, || {
        w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 1).unwrap();
    });
    // Switching protection on adds a signer: that needs the passkey's
    // lookup entry back.
    let hardening = MlDsaKey::hardening(60);
    let change = rent_of(&w, || {
        w.batch(
            &wallet.address,
            &[w.add_rule("manatee#01", &[&wallet.passkey, &hardening])],
            0,
            &[&wallet.passkey],
        )
        .unwrap();
    });
    // The recovery code signs: its rule and signer come back.
    let recovery = rent_of(&w, || {
        w.pay(&wallet.address, 1, &[&wallet.recovery], &friend, 1).unwrap();
    });
    println!(
        "after 130 idle days: first payment {:.4} XLM of rent, first change {:.4}, first use of the recovery code {:.4}",
        xlm(payment),
        xlm(change),
        xlm(recovery)
    );

    let ledger = Ledger::of(&w.e);
    for key in [&keys.instance, &keys.passkey_rule, &keys.passkey_lookup, &keys.recovery_rule] {
        assert!(ledger.days_left(key).is_some());
    }
    // Each is well within what the fee account keeps.
    for rent in [payment, change, recovery] {
        assert!(rent < FEE_RESERVE / 3, "{rent} stroops of rent");
    }
}

#[test]
fn a_wallet_does_not_pay_for_the_code_all_wallets_share() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    w.fund(&wallet.address, 1_000_000);
    let friend = Address::generate(&w.e);
    let keys = Keys::of(&w, &wallet);
    w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 1).unwrap();

    // Nobody renews anything. The wallet pays every day, also once its own
    // entries need extending, from day 91.
    for day in 1..=118u32 {
        w.advance_ledgers(DAY);
        let rent = rent_of(&w, || {
            w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 1).unwrap();
        });
        assert!(rent < MOST_RENT_IN_USE, "day {day}: {rent} stroops of rent");
    }

    // Its own entries are kept, the code has run down with the calendar.
    let ledger = Ledger::of(&w.e);
    assert!(matches!(ledger.days_left(&keys.instance), Some(29 | 30)));
    assert_eq!(ledger.days_left(&keys.code), Some(1));
    assert_eq!(ledger.days_left(&keys.p256_code), Some(1));
}

#[test]
fn the_shared_code_has_to_be_renewed_by_someone() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    w.fund(&wallet.address, 1_000_000);
    let friend = Address::generate(&w.e);
    let keys = Keys::of(&w, &wallet);
    let ledger = Ledger::of(&w.e);

    println!();
    println!(
        "| {:<23} | {:>10} | {:>12} | {:>12} | {:>12} | {:>13} |",
        "code", "file, bytes", "rent, bytes", "XLM a day", "XLM a year", "XLM to restore"
    );
    println!("|{:-<25}|{:->12}|{:->14}|{:->14}|{:->14}|{:->15}|", "", "", "", "", "", "");
    let mut per_day_all = 0;
    let mut restore_of = std::collections::HashMap::new();
    for (name, wasm) in [
        ("account", account::WASM),
        ("P-256 passkey verifier", webauthn::WASM),
        ("ML-DSA verifier", mldsa::WASM),
        ("recovery index", index::WASM),
        ("deployer", deployer::WASM),
        ("ML-DSA passkey verifier", webauthn_mldsa::WASM),
        ("key registry", key_registry::WASM),
    ] {
        let key = code_key(sha256(wasm));
        let per_day = ledger.rent_per_day(&key);
        let restore = per_day * NEW_ENTRY_DAYS;
        per_day_all += per_day;
        restore_of.insert(name, restore);
        println!(
            "| {:<23} | {:>10} | {:>12} | {:>12.4} | {:>12.1} | {:>13.1} |",
            name,
            wasm.len(),
            ledger.entry(&key).rent_size,
            xlm(per_day),
            xlm(per_day * 365),
            xlm(restore)
        );
    }
    println!(
        "| {:<23} | {:>10} | {:>12} | {:>12.4} | {:>12.1} | {:>13} |",
        "all seven",
        "",
        "",
        xlm(per_day_all),
        xlm(per_day_all * 365),
        ""
    );
    println!();

    // Rent goes by the size in memory, many times the file.
    assert!(ledger.entry(&keys.code).rent_size > 10 * account::WASM.len() as u32);
    // Keeping all of it alive is a few hundred XLM a year at this rate.
    assert!(per_day_all * 365 < 400 * 10_000_000);
    // Restoring the account's code or the passkey verifier is beyond a fee
    // account: a wallet cannot rescue itself once they are archived.
    assert!(restore_of["account"] > 20 * FEE_RESERVE);
    assert!(restore_of["P-256 passkey verifier"] > 10 * FEE_RESERVE);

    // Left alone, both run out on day 120. The test environment restores
    // them for whoever comes next, as the network would if that transaction
    // could pay: here is the bill.
    w.advance_ledgers(121 * DAY);
    assert_eq!(Ledger::of(&w.e).days_left(&keys.code), None);
    assert_eq!(Ledger::of(&w.e).days_left(&keys.mldsa_code), None);
    let rent = rent_of(&w, || {
        w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 1).unwrap();
    });
    println!("the first payment after the shared code was archived: {:.1} XLM of rent", xlm(rent));
    assert!(rent > restore_of["account"] + restore_of["P-256 passkey verifier"]);
}
