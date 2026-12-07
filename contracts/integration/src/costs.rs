//! What the wallet's transactions cost. Prints a table; run it with
//! `cargo test -p manatee-integration-tests costs -- --nocapture`.
//!
//! The numbers are the test environment's metering of the built Wasm, the
//! same model the network uses, on a ledger with mainnet's entry lifetimes.
//! Fees use mainnet's rates of 2026-12-06. The size is that of the
//! account's authorization entry alone; the fee assumes the rest of the
//! transaction adds 700 bytes.
use soroban_env_host::fees::FeeConfiguration;
use soroban_sdk::{testutils::Address as _, Address};

use crate::{
    keys::{MlDsaKey, MlDsaSet, NativePasskey, Passkey},
    world::{account, World},
};

/// Mainnet's limits on one transaction, 2026-12-06.
const MAX_INSTRUCTIONS: i64 = 400_000_000;
const MAX_TX_SIZE: usize = 132_096;
const MAX_WRITE_BYTES: u32 = 132_096;

/// Mainnet's fee rates, 2026-12-06, in stroops.
const FEES: FeeConfiguration = FeeConfiguration {
    fee_per_instruction_increment: 3,
    fee_per_disk_read_entry: 781,
    fee_per_write_entry: 1250,
    fee_per_disk_read_1kb: 223,
    fee_per_write_1kb: 437,
    fee_per_historical_1kb: 2029,
    fee_per_contract_event_1kb: 2500,
    fee_per_transaction_size_1kb: 203,
};
/// Rent per kilobyte: the network's minimum, which applies while its state
/// is below about 2 GB. It was 1.8 GB.
const RENT_FEE_1KB: i64 = 1000;
const PERSISTENT_RENT_DENOMINATOR: i64 = 1215;
const TEMPORARY_RENT_DENOMINATOR: i64 = 2430;
/// What a transaction adds around the authorization entry.
const TX_OVERHEAD_BYTES: usize = 700;

struct Row {
    what: &'static str,
    instructions: i64,
    read_entries: u32,
    write_entries: u32,
    write_bytes: u32,
    entry_size: usize,
    /// For computing, reading, writing, events and the transaction's size.
    resource_fee: i64,
    /// For the lifetime of new and extended entries.
    rent_fee: i64,
}

fn measure(w: &World, what: &'static str, has_entry: bool) -> Row {
    let resources = w.e.cost_estimate().resources();
    let fee = resources.estimate_fees(
        &FEES,
        RENT_FEE_1KB,
        PERSISTENT_RENT_DENOMINATOR,
        TEMPORARY_RENT_DENOMINATOR,
    );
    let rent_fee = fee.persistent_entry_rent + fee.temporary_entry_rent;
    let entry_size = if has_entry { w.last_entry_size.get() } else { 250 };
    let size_fee = (entry_size + TX_OVERHEAD_BYTES) as i64
        * (FEES.fee_per_transaction_size_1kb + FEES.fee_per_historical_1kb)
        / 1024;
    Row {
        what,
        instructions: resources.instructions,
        read_entries: resources.disk_read_entries + resources.memory_read_entries,
        write_entries: resources.write_entries,
        write_bytes: resources.write_bytes,
        entry_size: if has_entry { entry_size } else { 0 },
        resource_fee: fee.total - rent_fee + size_fee,
        rent_fee,
    }
}

#[test]
fn costs() {
    let w = World::new();
    let friend = Address::generate(&w.e);
    let mut rows = std::vec::Vec::new();

    // Creating a wallet: passkey, recovery code and index registration.
    let wallet = w.create_wallet(1);
    rows.push(measure(&w, "create a wallet", false));
    w.fund(&wallet.address, 1_000_000);

    w.pay(&wallet.address, 0, &[&wallet.passkey], &friend, 10).unwrap();
    rows.push(measure(&w, "pay, passkey", true));

    w.pay(&wallet.address, 1, &[&wallet.recovery], &friend, 10).unwrap();
    rows.push(measure(&w, "pay, recovery code (ML-DSA-87)", true));

    // Protection on, in its two steps.
    let hardening = MlDsaKey::hardening(60);
    w.batch(
        &wallet.address,
        &[w.add_rule("manatee#01", &[&wallet.passkey, &hardening])],
        0,
        &[&wallet.passkey],
    )
    .unwrap();
    rows.push(measure(&w, "protection on, step 1", true));
    w.batch(&wallet.address, &[account::Op::RemoveRule(0)], 2, &[&wallet.passkey, &hardening])
        .unwrap();
    rows.push(measure(&w, "protection on, step 2", true));

    w.pay(&wallet.address, 2, &[&wallet.passkey, &hardening], &friend, 10).unwrap();
    rows.push(measure(&w, "pay, passkey + ML-DSA-87", true));

    // The same with the smaller parameter sets, to compare.
    for (set, what) in
        [(MlDsaSet::L65, "pay, passkey + ML-DSA-65"), (MlDsaSet::L44, "pay, passkey + ML-DSA-44")]
    {
        let key = MlDsaKey::hardening_with(set, 61);
        let results = w
            .batch(
                &wallet.address,
                &[w.add_rule("compare", &[&wallet.passkey, &key])],
                2,
                &[&wallet.passkey, &hardening],
            )
            .unwrap();
        let rule_id: u32 =
            soroban_sdk::TryFromVal::try_from_val(&w.e, &results.get_unchecked(0)).unwrap();
        w.pay(&wallet.address, rule_id, &[&wallet.passkey, &key], &friend, 10).unwrap();
        rows.push(measure(&w, what, true));
    }

    // Everyday changes.
    let phone = Passkey::new(50);
    w.batch(
        &wallet.address,
        &[w.add_rule("manatee#02", &[&phone])],
        2,
        &[&wallet.passkey, &hardening],
    )
    .unwrap();
    rows.push(measure(&w, "add a passkey (signed with protection)", true));

    let other = w.create_wallet(2);
    w.fund(&other.address, 1_000_000);
    let laptop = Passkey::new(51);
    w.batch(&other.address, &[w.add_rule("manatee#02", &[&laptop])], 0, &[&other.passkey]).unwrap();
    rows.push(measure(&w, "add a passkey", true));
    w.batch(&other.address, &[account::Op::RemoveRule(2)], 0, &[&other.passkey]).unwrap();
    rows.push(measure(&w, "remove a passkey", true));
    w.batch(
        &other.address,
        &[account::Op::RenameRule(0, w.name("my phone"))],
        0,
        &[&other.passkey],
    )
    .unwrap();
    rows.push(measure(&w, "rename a passkey", true));

    let new_recovery = MlDsaKey::recovery(3);
    let new_lookup = ed25519_dalek::SigningKey::from_bytes(&[3u8; 32]);
    w.batch(
        &other.address,
        &[
            w.add_rule("recovery", &[&new_recovery]),
            w.register_op(&new_lookup, &other.address),
            account::Op::RemoveRule(1),
        ],
        0,
        &[&other.passkey],
    )
    .unwrap();
    rows.push(measure(&w, "replace the recovery code", true));

    // Two of three recovery codes.
    let (first, second, third) =
        (MlDsaKey::recovery(71), MlDsaKey::recovery(72), MlDsaKey::recovery(73));
    let results = w
        .batch(
            &other.address,
            &[w.add_rule_with_threshold("recovery", &[&first, &second, &third], Some(2))],
            0,
            &[&other.passkey],
        )
        .unwrap();
    rows.push(measure(&w, "set up 2-of-3 recovery", true));
    let rule_id: u32 =
        soroban_sdk::TryFromVal::try_from_val(&w.e, &results.get_unchecked(0)).unwrap();
    w.pay(&other.address, rule_id, &[&first, &third], &friend, 10).unwrap();
    rows.push(measure(&w, "pay, 2-of-3 recovery (2 x ML-DSA-87)", true));

    w.batch(&other.address, &[account::Op::Upgrade(w.account_code.clone())], 0, &[&other.passkey])
        .unwrap();
    rows.push(measure(&w, "upgrade", true));

    // A passkey whose own key is ML-DSA-87, as 1Password makes them: its
    // key registered in the creating transaction.
    let ephemeral = World::ephemeral_key(4);
    let native_wallet = w.address_of(&ephemeral);
    let native = NativePasskey::new(4);
    let native_recovery = MlDsaKey::recovery(4);
    let native_lookup = ed25519_dalek::SigningKey::from_bytes(&[4 ^ 0x55; 32]);
    w.deploy(
        &ephemeral,
        &[
            w.register_key_op(&native.public_key()),
            w.add_rule("manatee#01", &[&native]),
            w.add_rule("recovery", &[&native_recovery]),
            w.register_op(&native_lookup, &native_wallet),
        ],
    )
    .unwrap();
    rows.push(measure(&w, "create a wallet, ML-DSA-87 passkey", false));
    w.fund(&native_wallet, 1_000_000);
    w.pay(&native_wallet, 0, &[&native], &friend, 10).unwrap();
    rows.push(measure(&w, "pay, ML-DSA-87 passkey", true));

    let small = NativePasskey::with_set(MlDsaSet::L44, 6);
    w.batch(
        &native_wallet,
        &[w.register_key_op(&small.public_key()), w.add_rule("manatee#02", &[&small])],
        0,
        &[&native],
    )
    .unwrap();
    rows.push(measure(&w, "add an ML-DSA-44 passkey (signed by -87)", true));
    w.pay(&native_wallet, 2, &[&small], &friend, 10).unwrap();
    rows.push(measure(&w, "pay, ML-DSA-44 passkey", true));

    println!();
    println!(
        "| {:<40} | {:>12} | {:>6} | {:>5} | {:>6} | {:>11} | {:>10} | {:>8} | {:>9} |",
        "transaction",
        "instructions",
        "% max",
        "reads",
        "writes",
        "write bytes",
        "auth entry",
        "fee, XLM",
        "rent, XLM"
    );
    println!(
        "|{:-<42}|{:->14}|{:->8}|{:->7}|{:->8}|{:->13}|{:->12}|{:->10}|{:->11}|",
        "", "", "", "", "", "", "", "", ""
    );
    for row in &rows {
        println!(
            "| {:<40} | {:>12} | {:>5.1}% | {:>5} | {:>6} | {:>11} | {:>10} | {:>8.5} | {:>9.5} |",
            row.what,
            row.instructions,
            row.instructions as f64 * 100.0 / MAX_INSTRUCTIONS as f64,
            row.read_entries,
            row.write_entries,
            row.write_bytes,
            row.entry_size,
            row.resource_fee as f64 / 1e7,
            row.rent_fee as f64 / 1e7,
        );
    }
    println!();

    // Everything fits with room to spare. The environment already enforces
    // the limits; these make the margins part of the test.
    for row in &rows {
        assert!(row.instructions < MAX_INSTRUCTIONS / 2, "{}: instructions", row.what);
        assert!(row.entry_size < MAX_TX_SIZE / 4, "{}: size", row.what);
        assert!(row.write_bytes < MAX_WRITE_BYTES / 4, "{}: write bytes", row.what);
        // No transaction costs more than a tenth of an XLM, creation aside.
        assert!(row.resource_fee + row.rent_fee < 10_000_000, "{}: fee", row.what);
    }
    let create = &rows[0];
    assert!(create.resource_fee + create.rent_fee < 10_000_000, "creating a wallet: fee");
}
