//! # Manatee account
//!
//! The smart account of Manatee Wallet: a thin wrapper around OpenZeppelin
//! `stellar-accounts`. Rules, signers, policies and the authorization check
//! are the library's, unchanged. The wrapper adds four things.
//!
//! **One way to change the account.** [`ManateeAccount::batch`] runs a list
//! of [`Op`]s in order, all or nothing. The library's single-step functions
//! (add a rule, remove a signer, ...) are not exported, so every change goes
//! through the same checks. Creating an account runs the same kind of list,
//! so any initial configuration is one transaction.
//!
//! **A key that works is always left.** A batch names a *keeper* rule, and
//! the account checks, while authorizing, that the keeper is the rule the
//! batch was signed with. The keeper must be a `Default` rule that never
//! expires. The batch may not remove it, nor change its signers, policies or
//! expiry, nor call one of its policies, so after every change the account
//! still holds the rule that just signed. An authorization that covers a
//! call to the account may cover nothing else: otherwise two batches could
//! be approved together and each remove the other's keeper.
//!
//! **A list of rules.** [`ManateeAccount::get_context_rules`] pages through
//! the rules by id. The library has no such function.
//!
//! **A version number**, see [`ManateeAccount::version`].
//!
//! The wrapper keeps no data of its own and knows no verifier, policy or
//! other contract: their addresses arrive in the operations.
//!
//! What this protects is the account's own data, against a change that
//! costs the account the key making it. It does not make a rule
//! indestructible:
//!
//! - A policy keeps what it knows about a rule in its own contract. A rule
//!   cannot call one of its own policies directly: the policy would have to
//!   approve the call while already running it, and the host does not let a
//!   contract be entered twice. A batch cannot either, as said above. But a
//!   rule can authorize another contract to make that call on the account's
//!   behalf, and a policy may stop approving for reasons of its own.
//! - The same goes for a verifier that keeps state.
//! - `Upgrade` installs whatever code it is given.
//! - The constructor checks that a permanent rule exists, not that anyone
//!   can sign with it.
#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext, ContractExecutable, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    panic_with_error, symbol_short, Address, BytesN, Env, IntoVal, Map, String, Symbol, TryFromVal,
    Val, Vec,
};
use stellar_accounts::smart_account::{
    self, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, Signer, SmartAccountError,
    SmartAccountStorageKey, SMART_ACCOUNT_EXTEND_AMOUNT, SMART_ACCOUNT_TTL_THRESHOLD,
};

#[cfg(test)]
mod test;

/// Version of this account's code, see [`ManateeAccount::version`].
pub const VERSION: u32 = 1;

/// Most operations one batch, or the constructor, may carry. The network's
/// limits on a transaction are usually reached first.
pub const MAX_OPS: u32 = 32;

/// Most rule ids one call to [`ManateeAccount::get_context_rules`] looks at.
pub const MAX_PAGE: u32 = 32;

/// Name of the function that changes the account. The authorization check
/// looks for it by this name.
const BATCH: Symbol = symbol_short!("batch");

/// Position of the keeper rule id among the arguments of `batch`.
const BATCH_KEEPER_ARG: u32 = 1;

/// One step of a batch. Except for `Call` and `Upgrade`, each is a function
/// of the OpenZeppelin library with the same arguments.
#[contracttype]
#[derive(Clone, Debug)]
pub enum Op {
    /// Creates a rule: context type, name, expiry ledger, signers, and
    /// policies with their install parameters. Result: the new rule's id.
    AddRule(ContextRuleType, String, Option<u32>, Vec<Signer>, Map<Address, Val>),
    /// Removes the rule with this id.
    RemoveRule(u32),
    /// Adds a signer to a rule: rule id, signer. Result: the signer's id.
    AddSigner(u32, Signer),
    /// Removes a signer from a rule: rule id, signer id.
    RemoveSigner(u32, u32),
    /// Adds policies to a rule: rule id, policies with their install
    /// parameters. They are installed in the order of their addresses.
    /// Result: their ids, in that order.
    AddPolicies(u32, Map<Address, Val>),
    /// Removes a policy from a rule: rule id, policy id.
    RemovePolicy(u32, u32),
    /// Renames a rule: rule id, new name.
    RenameRule(u32, String),
    /// Sets or clears the ledger a rule expires at: rule id, expiry.
    SetValidUntil(u32, Option<u32>),
    /// Calls another contract as this account: contract, function,
    /// arguments. Result: what the function returned. The contract sees this
    /// account as its direct caller, and that is the only authorization it
    /// gets: contracts it calls in turn do not. It cannot call back into
    /// this account. In a batch, the contract may not be a policy of the
    /// keeper.
    Call(Address, Symbol, Vec<Val>),
    /// Replaces this account's code with the uploaded code of this hash.
    /// The rest of the batch still runs the old code. The new code answers
    /// the next call to the account, and none can arrive before the batch
    /// has finished. Not allowed in the constructor.
    Upgrade(BytesN<32>),
}

/// One page of [`ManateeAccount::get_context_rules`].
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct RulePage {
    /// The rules found among the ids this call looked at, by ascending id.
    pub rules: Vec<ContextRule>,
    /// The id to continue from. Equal to `end_id` when there is no more.
    pub next_id: u32,
    /// One more than the highest id ever given to a rule. Ids are never
    /// reused, so a removed rule leaves a gap.
    pub end_id: u32,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AccountError {
    /// More than [`MAX_OPS`] operations.
    TooManyOps = 4000,
    /// The keeper is not a `Default` rule without expiry.
    KeeperNotPermanent = 4001,
    /// The batch was signed with a rule other than its keeper.
    KeeperNotSigner = 4002,
    /// An operation would remove the keeper or change its signers, policies
    /// or expiry.
    KeeperProtected = 4003,
    /// The keeper is gone or not the same after the batch as before it.
    KeeperChanged = 4004,
    /// A call to this account was authorized together with other calls.
    SelfCallNotAlone = 4005,
    /// The account was asked to authorize a call to itself that is not
    /// `batch(ops, keeper_rule_id)`.
    SelfCallUnknown = 4006,
    /// A `Call` operation targets this account.
    CallToSelf = 4007,
    /// The constructor left no `Default` rule without expiry.
    NoPermanentRule = 4008,
    /// An `Upgrade` operation in the constructor.
    UpgradeInConstructor = 4009,
    /// A `Call` operation targets a policy of the keeper.
    KeeperPolicyCall = 4010,
}

#[contract]
pub struct ManateeAccount;

#[contractimpl]
impl ManateeAccount {
    /// Creates the account by running `ops`, as [`Self::batch`] does but
    /// without a keeper: nobody has signed yet. Instead, when all operations
    /// have run, at least one `Default` rule without expiry must exist.
    /// Whether anyone can sign with that rule is for the creator to check.
    ///
    /// # Errors
    ///
    /// * [`AccountError::TooManyOps`] - more than [`MAX_OPS`] operations.
    /// * [`AccountError::NoPermanentRule`] - no `Default` rule without
    ///   expiry is left.
    /// * [`AccountError::UpgradeInConstructor`] - `ops` has an `Upgrade`.
    /// * [`AccountError::CallToSelf`] - a `Call` targets this account.
    /// * Any error of an operation.
    pub fn __constructor(e: &Env, ops: Vec<Op>) {
        run(e, &ops, None);

        if !has_permanent_rule(e) {
            panic_with_error!(e, AccountError::NoPermanentRule);
        }
    }

    /// Runs `ops` in order and returns one result per operation (see
    /// [`Op`]; void where an operation has none). If any operation fails,
    /// none takes effect.
    ///
    /// Requires this account's authorization, given through rule
    /// `keeper_rule_id` and for this call alone. The keeper must be a
    /// `Default` rule without expiry. `ops` may rename it and nothing else.
    /// An empty `ops` changes nothing and is a way to prove a rule can sign.
    ///
    /// # Errors
    ///
    /// * [`AccountError::TooManyOps`] - more than [`MAX_OPS`] operations.
    /// * [`AccountError::KeeperNotPermanent`] - the keeper is not a
    ///   `Default` rule without expiry.
    /// * [`AccountError::KeeperProtected`] - an operation targets the
    ///   keeper.
    /// * [`AccountError::KeeperPolicyCall`] - a `Call` targets a policy of
    ///   the keeper.
    /// * [`AccountError::KeeperChanged`] - the keeper is gone or differs
    ///   afterwards.
    /// * [`AccountError::CallToSelf`] - a `Call` targets this account.
    /// * Any error of an operation.
    ///
    /// Authorization fails with [`AccountError::KeeperNotSigner`],
    /// [`AccountError::SelfCallNotAlone`] or
    /// [`AccountError::SelfCallUnknown`], see [`Self::__check_auth`].
    pub fn batch(e: &Env, ops: Vec<Op>, keeper_rule_id: u32) -> Vec<Val> {
        e.current_contract_address().require_auth();

        let keeper = keeper(e, keeper_rule_id);
        let results = run(e, &ops, Some(&keeper));
        // The operations cannot touch the keeper. This is checked once more
        // from the outcome, whatever they did.
        if !rule_exists(e, keeper_rule_id)
            || unnamed(e, smart_account::get_context_rule(e, keeper_rule_id)) != keeper
        {
            panic_with_error!(e, AccountError::KeeperChanged);
        }

        results
    }

    /// Returns the rules whose ids are in `start_id..start_id + limit`, and
    /// where to continue. `limit` is brought into `1..=MAX_PAGE`, see
    /// [`MAX_PAGE`]. To read every rule, start at 0 and repeat from `next_id`
    /// until it equals `end_id`.
    pub fn get_context_rules(e: &Env, start_id: u32, limit: u32) -> RulePage {
        let end_id = next_rule_id(e);
        let stop = start_id.saturating_add(limit.clamp(1, MAX_PAGE)).min(end_id);

        let mut rules = Vec::new(e);
        for id in start_id..stop {
            if rule_exists(e, id) {
                rules.push_back(smart_account::get_context_rule(e, id));
            }
        }

        RulePage { rules, next_id: stop.max(start_id).min(end_id), end_id }
    }

    /// Returns the rule with this id.
    ///
    /// # Errors
    ///
    /// * [`SmartAccountError::ContextRuleNotFound`] - no such rule.
    pub fn get_context_rule(e: &Env, context_rule_id: u32) -> ContextRule {
        smart_account::get_context_rule(e, context_rule_id)
    }

    /// Returns how many rules the account has, expired ones included.
    pub fn get_context_rules_count(e: &Env) -> u32 {
        smart_account::get_context_rules_count(e)
    }

    /// Returns the id of a signer that is part of at least one rule.
    ///
    /// # Errors
    ///
    /// * [`SmartAccountError::SignerNotFound`] - no rule has this signer.
    pub fn get_signer_id(e: &Env, signer: Signer) -> u32 {
        smart_account::get_signer_id(e, &signer)
    }

    /// Returns the id of a policy that is part of at least one rule.
    ///
    /// # Errors
    ///
    /// * [`SmartAccountError::PolicyNotFound`] - no rule has this policy.
    pub fn get_policy_id(e: &Env, policy: Address) -> u32 {
        smart_account::get_policy_id(e, &policy)
    }

    /// Returns the 32 bytes a signer signs for `preimage`: the SHA-256 hash
    /// of its XDR encoding. Lets a client check the digest it computed.
    pub fn auth_digest(e: &Env, preimage: AuthDigestPreimage) -> BytesN<32> {
        preimage.digest(e)
    }

    /// Returns [`VERSION`], a constant in this account's code. It tells
    /// wallets and tools which interface to expect. It says nothing about
    /// whether the code can be trusted: only the code's hash does.
    pub fn version(_e: &Env) -> u32 {
        VERSION
    }
}

#[contractimpl]
impl CustomAccountInterface for ManateeAccount {
    type Error = SmartAccountError;
    type Signature = AuthPayload;

    /// Called by the host when something requires this account's
    /// authorization. Runs the OpenZeppelin check: every context is
    /// validated against the rule chosen for it, with that rule's signers
    /// and policies.
    ///
    /// Then, if a context is a call to this account:
    ///
    /// - it must be the only context ([`AccountError::SelfCallNotAlone`]);
    /// - it must be `batch(ops, keeper_rule_id)`
    ///   ([`AccountError::SelfCallUnknown`]);
    /// - the rule chosen for it must be `keeper_rule_id`
    ///   ([`AccountError::KeeperNotSigner`]);
    /// - that rule must be a `Default` rule without expiry
    ///   ([`AccountError::KeeperNotPermanent`]).
    ///
    /// A successful check also keeps the account's own ledger entry alive,
    /// see [`keep_alive`].
    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        smart_account::do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)?;

        check_self_calls(&e, &signatures, &auth_contexts);

        keep_alive(&e);

        Ok(())
    }
}

/// Extends the lifetime of this account's instance entry, as the library
/// does for the rules and signers an authorization reads.
///
/// The code is left alone. Every account runs the same code entry, and the
/// network charges rent for it by the size the code takes in memory, which
/// is several hundred times an account's own entries. Extending it from here
/// would bill one account, whichever comes first, for all of them, with the
/// amount decided by constants in code that cannot be changed afterwards.
/// Anyone can extend the code, or restore it, in a transaction of their own.
fn keep_alive(e: &Env) {
    e.deployer().extend_ttl_for_contract_instance(
        e.current_contract_address(),
        SMART_ACCOUNT_TTL_THRESHOLD,
        SMART_ACCOUNT_EXTEND_AMOUNT,
    );
}

/// Runs `ops` in order. With a keeper, refuses any operation that would
/// remove it or change its signers, policies or expiry, and any call to one
/// of its policies.
fn run(e: &Env, ops: &Vec<Op>, keeper: Option<&ContextRule>) -> Vec<Val> {
    if ops.len() > MAX_OPS {
        panic_with_error!(e, AccountError::TooManyOps);
    }

    let protect = |rule_id: u32| {
        if keeper.is_some_and(|keeper| keeper.id == rule_id) {
            panic_with_error!(e, AccountError::KeeperProtected);
        }
    };

    let mut results = Vec::new(e);
    for op in ops.iter() {
        let result: Val = match op {
            Op::AddRule(context_type, name, valid_until, signers, policies) => {
                smart_account::add_context_rule(
                    e,
                    &context_type,
                    &name,
                    valid_until,
                    &signers,
                    &policies,
                )
                .id
                .into_val(e)
            }
            Op::RemoveRule(rule_id) => {
                protect(rule_id);
                smart_account::remove_context_rule(e, rule_id);
                Val::VOID.into()
            }
            Op::AddSigner(rule_id, signer) => {
                protect(rule_id);
                smart_account::add_signer(e, rule_id, &signer).into_val(e)
            }
            Op::RemoveSigner(rule_id, signer_id) => {
                protect(rule_id);
                smart_account::remove_signer(e, rule_id, signer_id);
                Val::VOID.into()
            }
            Op::AddPolicies(rule_id, policies) => {
                protect(rule_id);
                // The library reports a missing rule per policy, so it would
                // let an empty set through.
                if !rule_exists(e, rule_id) {
                    panic_with_error!(e, SmartAccountError::ContextRuleNotFound);
                }
                let mut policy_ids: Vec<u32> = Vec::new(e);
                for (policy, install_param) in policies.iter() {
                    policy_ids.push_back(smart_account::add_policy(
                        e,
                        rule_id,
                        &policy,
                        install_param,
                    ));
                }
                policy_ids.into_val(e)
            }
            Op::RemovePolicy(rule_id, policy_id) => {
                protect(rule_id);
                smart_account::remove_policy(e, rule_id, policy_id);
                Val::VOID.into()
            }
            Op::RenameRule(rule_id, name) => {
                smart_account::update_context_rule_name(e, rule_id, &name);
                Val::VOID.into()
            }
            Op::SetValidUntil(rule_id, valid_until) => {
                protect(rule_id);
                smart_account::update_context_rule_valid_until(e, rule_id, valid_until);
                Val::VOID.into()
            }
            Op::Call(target, function, args) => {
                if target == e.current_contract_address() {
                    panic_with_error!(e, AccountError::CallToSelf);
                }
                // A policy takes orders from the account, and here the
                // account is the caller: the keeper's policies could be told
                // to forget it, or to ask for more than those who signed.
                if keeper.is_some_and(|keeper| keeper.policies.contains(&target)) {
                    panic_with_error!(e, AccountError::KeeperPolicyCall);
                }
                e.invoke_contract::<Val>(&target, &function, args)
            }
            Op::Upgrade(wasm_hash) => {
                if keeper.is_none() {
                    panic_with_error!(e, AccountError::UpgradeInConstructor);
                }
                e.deployer().update_current_contract(ContractExecutable::Wasm(wasm_hash));
                Val::VOID.into()
            }
        };
        results.push_back(result);
    }
    results
}

/// The keeper rule, [`unnamed`].
///
/// Fails if the rule does not exist, or is not a `Default` rule without
/// expiry.
fn keeper(e: &Env, rule_id: u32) -> ContextRule {
    let rule = smart_account::get_context_rule(e, rule_id);
    if !is_permanent(&rule) {
        panic_with_error!(e, AccountError::KeeperNotPermanent);
    }
    unnamed(e, rule)
}

/// `rule` with its name blanked, for comparing a keeper before and after a
/// batch: a batch may rename its keeper and nothing else.
fn unnamed(e: &Env, mut rule: ContextRule) -> ContextRule {
    rule.name = String::from_str(e, "");
    rule
}

/// Whether `rule` can authorize anything, forever: a `Default` rule without
/// expiry.
fn is_permanent(rule: &ContextRule) -> bool {
    rule.context_type == ContextRuleType::Default && rule.valid_until.is_none()
}

/// Applies the rules for authorizing calls to this account, see
/// [`ManateeAccount::__check_auth`]. Runs after the OpenZeppelin check, so
/// `signatures.context_rule_ids` has one id per context.
fn check_self_calls(e: &Env, signatures: &AuthPayload, auth_contexts: &Vec<Context>) {
    let this = e.current_contract_address();

    for (index, context) in auth_contexts.iter().enumerate() {
        let Context::Contract(ContractContext { contract, fn_name, args }) = context else {
            continue;
        };
        if contract != this {
            continue;
        }

        if auth_contexts.len() != 1 {
            panic_with_error!(e, AccountError::SelfCallNotAlone);
        }

        let keeper_arg = if fn_name == BATCH && args.len() == BATCH_KEEPER_ARG + 1 {
            args.get(BATCH_KEEPER_ARG).and_then(|arg| u32::try_from_val(e, &arg).ok())
        } else {
            None
        };
        let Some(keeper_rule_id) = keeper_arg else {
            panic_with_error!(e, AccountError::SelfCallUnknown);
        };

        if signatures.context_rule_ids.get(index as u32) != Some(keeper_rule_id) {
            panic_with_error!(e, AccountError::KeeperNotSigner);
        }

        keeper(e, keeper_rule_id);
    }
}

/// One more than the highest rule id given so far.
fn next_rule_id(e: &Env) -> u32 {
    e.storage().instance().get(&SmartAccountStorageKey::NextId).unwrap_or(0u32)
}

fn rule_exists(e: &Env, rule_id: u32) -> bool {
    e.storage().persistent().has(&SmartAccountStorageKey::ContextRuleData(rule_id))
}

/// Whether any rule is a `Default` rule without expiry.
fn has_permanent_rule(e: &Env) -> bool {
    (0..next_rule_id(e))
        .any(|id| rule_exists(e, id) && is_permanent(&smart_account::get_context_rule(e, id)))
}
