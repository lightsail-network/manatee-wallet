//! The test ledger's entries, how long each has left, and what a change in
//! their lifetimes costs. Rent is computed by the host's own function, with
//! mainnet's settings.
//!
//! Looking does not touch: the entries are read from a snapshot of the
//! ledger. Reading one through a contract would extend it, and reading an
//! archived one through the test environment restores it.
use std::collections::HashMap;

use soroban_env_host::{
    budget::Budget,
    e2e_invoke::entry_size_for_rent,
    fees::{compute_rent_fee, LedgerEntryRentChange, RentFeeConfiguration},
};
use soroban_sdk::{
    xdr::{
        ContractDataDurability, Hash, LedgerEntryData, LedgerKey, LedgerKeyContractCode,
        LedgerKeyContractData, Limits, ScVal, WriteXdr,
    },
    Address, Env, IntoVal, Symbol, TryFromVal, Val,
};

/// Ledgers in a day, at five seconds each.
pub const DAY: u32 = 17_280;

/// Mainnet's rent settings, 2026-12-07. The rate per kilobyte is the
/// network's minimum, which applies while its contract state is below about
/// 2 GB (it was 1.8 GB), and rises tenfold by 3 GB.
pub const RENT: RentFeeConfiguration = RentFeeConfiguration {
    fee_per_write_1kb: 437,
    fee_per_rent_1kb: 1000,
    fee_per_write_entry: 1250,
    persistent_rent_rate_denominator: 1215,
    temporary_rent_rate_denominator: 2430,
};

#[derive(Clone, Copy, Debug)]
pub struct Entry {
    /// The size rent is charged for. For code this is far more than the
    /// file: the network charges for the module as it holds it in memory.
    pub rent_size: u32,
    /// The last ledger the entry lives in.
    pub live_until: u32,
    pub persistent: bool,
    pub code: bool,
}

/// Every entry with a lifetime, at one moment.
pub struct Ledger {
    pub now: u32,
    pub entries: HashMap<LedgerKey, Entry>,
}

impl Ledger {
    pub fn of(e: &Env) -> Ledger {
        let snapshot = e.to_ledger_snapshot();
        let budget = Budget::default();
        let mut entries = HashMap::new();
        for (key, (entry, live_until)) in snapshot.ledger_entries {
            let Some(live_until) = live_until else {
                continue;
            };
            let size = entry.to_xdr(Limits::none()).unwrap().len() as u32;
            let rent_size = entry_size_for_rent(&budget, &entry, size).unwrap();
            let persistent = match key.as_ref() {
                LedgerKey::ContractData(data) => {
                    data.durability == ContractDataDurability::Persistent
                }
                _ => true,
            };
            let code = matches!(entry.data, LedgerEntryData::ContractCode(_));
            entries.insert(*key, Entry { rent_size, live_until, persistent, code });
        }
        Ledger { now: snapshot.sequence_number, entries }
    }

    pub fn entry(&self, key: &LedgerKey) -> Entry {
        *self.entries.get(key).unwrap_or_else(|| panic!("no entry for {key:?}"))
    }

    /// Whole days the entry has left, or `None` once it is archived.
    pub fn days_left(&self, key: &LedgerKey) -> Option<u32> {
        let entry = self.entry(key);
        (entry.live_until >= self.now).then(|| (entry.live_until - self.now) / DAY)
    }

    /// The rent, in stroops, of whatever turned the ledger `before` into
    /// this one: every lifetime that grew, every entry that is new, grew in
    /// size or came back from the archive.
    pub fn rent_since(&self, before: &Ledger) -> i64 {
        self.rent_where(before, |_| true)
    }

    /// The same, counting only the entries `counts` picks.
    pub fn rent_where(&self, before: &Ledger, counts: impl Fn(&LedgerKey) -> bool) -> i64 {
        let mut changes = Vec::new();
        for (key, new) in &self.entries {
            // An entry past its lifetime was not touched.
            if !counts(key) || new.live_until < self.now {
                continue;
            }
            // An entry restored from the archive pays like a new one.
            let old = before.entries.get(key).filter(|old| old.live_until >= self.now);
            let (old_size, old_live_until) =
                old.map_or((0, 0), |old| (old.rent_size, old.live_until));
            if new.live_until == old_live_until && new.rent_size <= old_size {
                continue;
            }
            changes.push(LedgerEntryRentChange {
                is_persistent: new.persistent,
                is_code_entry: new.code,
                old_size_bytes: old_size,
                new_size_bytes: new.rent_size,
                old_live_until_ledger: old_live_until,
                new_live_until_ledger: new.live_until,
            });
        }
        compute_rent_fee(&changes, &RENT, self.now)
    }

    /// What keeping `key` alive costs per day, in stroops.
    pub fn rent_per_day(&self, key: &LedgerKey) -> i64 {
        let entry = self.entry(key);
        let change = LedgerEntryRentChange {
            is_persistent: entry.persistent,
            is_code_entry: entry.code,
            old_size_bytes: entry.rent_size,
            new_size_bytes: entry.rent_size,
            old_live_until_ledger: self.now,
            new_live_until_ledger: self.now + DAY * 1000,
        };
        // Over a thousand days, so the fixed part of one extension vanishes.
        compute_rent_fee(&[change], &RENT, self.now) / 1000
    }
}

/// The entry holding a contract's instance.
pub fn instance_key(contract: &Address) -> LedgerKey {
    LedgerKey::ContractData(LedgerKeyContractData {
        contract: contract.into(),
        key: ScVal::LedgerKeyContractInstance,
        durability: ContractDataDurability::Persistent,
    })
}

/// The entry holding the code with this hash.
pub fn code_key(hash: [u8; 32]) -> LedgerKey {
    LedgerKey::ContractCode(LedgerKeyContractCode { hash: Hash(hash) })
}

/// A persistent entry of `contract` under `key`.
pub fn data_key(e: &Env, contract: &Address, key: Val) -> LedgerKey {
    LedgerKey::ContractData(LedgerKeyContractData {
        contract: contract.into(),
        key: ScVal::try_from_val(e, &key).unwrap(),
        durability: ContractDataDurability::Persistent,
    })
}

/// A persistent entry of `contract` whose key is an enum variant with one
/// value, as `#[contracttype]` encodes it: `[name, value]`.
pub fn variant_key<T: IntoVal<Env, Val>>(
    e: &Env,
    contract: &Address,
    name: &str,
    value: T,
) -> LedgerKey {
    let value: Val = value.into_val(e);
    let key = soroban_sdk::vec![e, Symbol::new(e, name).into_val(e), value];
    data_key(e, contract, key.into_val(e))
}

pub fn xlm(stroops: i64) -> f64 {
    stroops as f64 / 1e7
}
