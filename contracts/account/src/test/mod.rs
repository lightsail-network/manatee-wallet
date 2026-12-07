//! Tests of the account's own logic, run natively. Signers use an Ed25519
//! verifier, because what is tested here does not depend on the signature
//! scheme. The integration tests run the built Wasm with passkey and ML-DSA
//! signers.
extern crate std;

mod batch;
mod check_auth;
mod constructor;
mod invariant;
mod keeper;
mod policy;
mod rules;

use std::{cell::Cell, vec::Vec as StdVec};

use ed25519_dalek::{Signer as _, SigningKey};
use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contractimpl, contracttype,
    testutils::Ledger as _,
    vec,
    xdr::{
        Hash as XdrHash, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs,
        Limits, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, WriteXdr,
    },
    Address, Bytes, BytesN, Env, Error, IntoVal, InvokeError, Map, String, Symbol, TryFromVal, Val,
    Vec,
};
use stellar_accounts::{
    policies::{
        simple_threshold::{self, SimpleThresholdAccountParams},
        Policy,
    },
    smart_account::{
        AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, Signer, SmartAccountError,
    },
    verifiers::{ed25519, Verifier},
};

use crate::{AccountError, ManateeAccount, ManateeAccountClient, Op};

// ################## TEST CONTRACTS ##################

#[contract]
pub struct Ed25519Verifier;

#[contractimpl]
impl Verifier for Ed25519Verifier {
    type KeyData = BytesN<32>;
    type SigData = BytesN<64>;

    fn verify(e: &Env, hash: Bytes, key_data: BytesN<32>, sig_data: BytesN<64>) -> bool {
        ed25519::verify(e, &hash, &key_data, &sig_data)
    }

    fn canonicalize_key(e: &Env, key_data: BytesN<32>) -> Bytes {
        ed25519::canonicalize_key(e, &key_data)
    }

    fn batch_canonicalize_key(e: &Env, key_data: Vec<BytesN<32>>) -> Vec<Bytes> {
        ed25519::batch_canonicalize_key(e, &key_data)
    }
}

/// The OpenZeppelin threshold policy, as its example contract wraps it.
#[contract]
pub struct ThresholdPolicy;

#[contractimpl]
impl Policy for ThresholdPolicy {
    type AccountParams = SimpleThresholdAccountParams;

    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        simple_threshold::enforce(
            e,
            &context,
            &authenticated_signers,
            &context_rule,
            &smart_account,
        )
    }

    fn install(
        e: &Env,
        install_params: SimpleThresholdAccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        simple_threshold::install(e, &install_params, &context_rule, &smart_account)
    }

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        simple_threshold::uninstall(e, &context_rule, &smart_account)
    }
}

/// What the library's threshold policy offers besides the three functions
/// every policy has.
#[contractimpl]
impl ThresholdPolicy {
    pub fn set_threshold(
        e: &Env,
        threshold: u32,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        simple_threshold::set_threshold(e, threshold, &context_rule, &smart_account)
    }

    pub fn get_threshold(e: &Env, context_rule_id: u32, smart_account: Address) -> u32 {
        simple_threshold::get_threshold(e, context_rule_id, &smart_account)
    }
}

/// What a [`Meddler`] does to the account when it is installed.
#[contracttype]
#[derive(Clone, Debug)]
pub enum Meddle {
    /// Removes the rule with this id.
    Remove(u32),
    /// Gives the rule with this id an expiry.
    Expire(u32),
    /// Adds a signer to the rule with this id.
    AddSigner(u32, Signer),
    /// Renames the rule with this id.
    Rename(u32),
}

/// A policy that changes the account's rules while a batch installs it,
/// writing to the account's storage as only the test environment lets a
/// contract do. No operation can do this, and no contract on the network:
/// the tests use it to reach the comparison of the keeper after a batch.
#[contract]
pub struct Meddler;

#[contractimpl]
impl Policy for Meddler {
    type AccountParams = Meddle;

    fn enforce(
        _e: &Env,
        _context: Context,
        _authenticated_signers: Vec<Signer>,
        _context_rule: ContextRule,
        _smart_account: Address,
    ) {
    }

    fn install(
        e: &Env,
        install_params: Meddle,
        _context_rule: ContextRule,
        smart_account: Address,
    ) {
        use stellar_accounts::smart_account as library;
        e.as_contract(&smart_account, || match install_params {
            Meddle::Remove(id) => library::remove_context_rule(e, id),
            Meddle::Expire(id) => {
                library::update_context_rule_valid_until(e, id, Some(e.ledger().sequence() + 10));
            }
            Meddle::AddSigner(id, signer) => {
                library::add_signer(e, id, &signer);
            }
            Meddle::Rename(id) => {
                library::update_context_rule_name(e, id, &String::from_str(e, "meddled"));
            }
        });
    }

    fn uninstall(_e: &Env, _context_rule: ContextRule, _smart_account: Address) {}
}

#[contracttype]
enum TargetKey {
    Value,
}

/// A contract for the account to call.
#[contract]
pub struct Target;

#[contractimpl]
impl Target {
    /// Stores `value` on behalf of `caller` and returns it plus one.
    pub fn poke(e: &Env, caller: Address, value: u32) -> u32 {
        caller.require_auth();
        e.storage().instance().set(&TargetKey::Value, &value);
        value + 1
    }

    pub fn value(e: &Env) -> Option<u32> {
        e.storage().instance().get(&TargetKey::Value)
    }

    /// Asks `inner` to store a value on behalf of `caller`: `caller` is then
    /// two calls away from where its authorization is required.
    pub fn relay(e: &Env, inner: Address, caller: Address, value: u32) -> u32 {
        TargetClient::new(e, &inner).poke(&caller, &value)
    }

    /// Calls back into the account.
    pub fn call_back(e: &Env, account: Address) -> u32 {
        ManateeAccountClient::new(e, &account).version()
    }

    pub fn fail(_e: &Env) {
        panic!("target failed");
    }

    /// Runs two batches on the account, without requiring anything itself.
    pub fn two_batches(
        e: &Env,
        account: Address,
        first: Vec<Op>,
        first_keeper: u32,
        second: Vec<Op>,
        second_keeper: u32,
    ) {
        let client = ManateeAccountClient::new(e, &account);
        client.batch(&first, &first_keeper);
        client.batch(&second, &second_keeper);
    }

    /// Requires the account's authorization, then runs two batches on it.
    pub fn two_batches_with_auth(
        e: &Env,
        account: Address,
        first: Vec<Op>,
        first_keeper: u32,
        second: Vec<Op>,
        second_keeper: u32,
    ) {
        account.require_auth();
        Self::two_batches(e, account, first, first_keeper, second, second_keeper);
    }

    /// Runs one batch on the account, without requiring anything itself.
    pub fn one_batch(e: &Env, account: Address, ops: Vec<Op>, keeper: u32) {
        ManateeAccountClient::new(e, &account).batch(&ops, &keeper);
    }

    /// Requires the account's authorization, then calls `function` of
    /// `contract`: a call the account authorized beforehand, below this one,
    /// rather than one it makes itself.
    pub fn forward(
        e: &Env,
        account: Address,
        contract: Address,
        function: Symbol,
        args: Vec<Val>,
    ) -> Val {
        account.require_auth();
        e.invoke_contract::<Val>(&contract, &function, args)
    }
}

// ################## WORLD ##################

pub struct World {
    pub e: Env,
    pub verifier: Address,
    pub policy: Address,
    pub target: Address,
    nonce: Cell<i64>,
}

pub fn world() -> World {
    let e = Env::default();
    let verifier = e.register(Ed25519Verifier, ());
    let policy = e.register(ThresholdPolicy, ());
    let target = e.register(Target, ());
    World { e, verifier, policy, target, nonce: Cell::new(1) }
}

impl World {
    /// The signer of an Ed25519 key, as the account stores it.
    pub fn signer(&self, key: &SigningKey) -> Signer {
        Signer::External(
            self.verifier.clone(),
            Bytes::from_array(&self.e, key.verifying_key().as_bytes()),
        )
    }

    /// An operation that attaches the threshold policy to a rule.
    pub fn add_threshold(&self, rule_id: u32, threshold: u32) -> Op {
        let mut policies: Map<Address, Val> = Map::new(&self.e);
        policies
            .set(self.policy.clone(), SimpleThresholdAccountParams { threshold }.into_val(&self.e));
        Op::AddPolicies(rule_id, policies)
    }

    /// An operation that adds a `Default` rule without expiry or policies.
    pub fn add_rule(&self, name: &str, keys: &[&SigningKey]) -> Op {
        self.add_rule_with(ContextRuleType::Default, name, None, keys, None)
    }

    /// An operation that adds a rule. `threshold` attaches the threshold
    /// policy with that value.
    pub fn add_rule_with(
        &self,
        context_type: ContextRuleType,
        name: &str,
        valid_until: Option<u32>,
        keys: &[&SigningKey],
        threshold: Option<u32>,
    ) -> Op {
        let mut signers = Vec::new(&self.e);
        for key in keys {
            signers.push_back(self.signer(key));
        }
        let mut policies: Map<Address, Val> = Map::new(&self.e);
        if let Some(threshold) = threshold {
            policies.set(
                self.policy.clone(),
                SimpleThresholdAccountParams { threshold }.into_val(&self.e),
            );
        }
        Op::AddRule(context_type, String::from_str(&self.e, name), valid_until, signers, policies)
    }

    /// An operation that adds a rule whose policy is a [`Meddler`]: the
    /// account's rules are changed behind the batch that runs it.
    pub fn meddle(&self, how: Meddle, key: &SigningKey) -> Op {
        let meddler = self.e.register(Meddler, ());
        let mut policies: Map<Address, Val> = Map::new(&self.e);
        policies.set(meddler, how.into_val(&self.e));
        Op::AddRule(
            ContextRuleType::Default,
            String::from_str(&self.e, "bait"),
            None,
            vec![&self.e, self.signer(key)],
            policies,
        )
    }

    /// The threshold the policy holds for a rule of `account`.
    pub fn threshold(&self, account: &Address, rule_id: u32) -> u32 {
        ThresholdPolicyClient::new(&self.e, &self.policy).get_threshold(&rule_id, account)
    }

    /// Creates an account from `ops`.
    pub fn create(&self, ops: &[Op]) -> Address {
        self.e.register(ManateeAccount, (Vec::from_slice(&self.e, ops),))
    }

    /// Creates an account from `ops` at an address chosen beforehand.
    pub fn create_at(&self, account: &Address, ops: &[Op]) -> Address {
        self.e.register_at(account, ManateeAccount, (Vec::from_slice(&self.e, ops),))
    }

    pub fn client(&self, account: &Address) -> ManateeAccountClient<'static> {
        ManateeAccountClient::new(&self.e, account)
    }

    /// Every rule of the account, read page by page.
    pub fn rules(&self, account: &Address) -> StdVec<ContextRule> {
        let client = self.client(account);
        let mut out = StdVec::new();
        let mut start = 0;
        loop {
            let page = client.get_context_rules(&start, &3);
            out.extend(page.rules.iter());
            if page.next_id >= page.end_id {
                return out;
            }
            start = page.next_id;
        }
    }

    pub fn to_scval<T: IntoVal<Env, Val>>(&self, value: T) -> ScVal {
        ScVal::try_from_val(&self.e, &value.into_val(&self.e)).unwrap()
    }

    /// The authorized invocation of `batch(ops, keeper)` on `account`.
    pub fn batch_invocation(
        &self,
        account: &Address,
        ops: &Vec<Op>,
        keeper: u32,
    ) -> SorobanAuthorizedInvocation {
        invocation(
            account,
            "batch",
            std::vec![self.to_scval(ops.clone()), self.to_scval(keeper)],
            std::vec![],
        )
    }

    /// The payload the host derives for an authorization entry.
    pub fn payload(
        &self,
        nonce: i64,
        expiration: u32,
        root: &SorobanAuthorizedInvocation,
    ) -> BytesN<32> {
        let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: XdrHash(self.e.ledger().get().network_id),
            nonce,
            signature_expiration_ledger: expiration,
            invocation: root.clone(),
        });
        let xdr = preimage.to_xdr(Limits::none()).unwrap();
        self.e.crypto().sha256(&Bytes::from_slice(&self.e, &xdr)).to_bytes()
    }

    /// What the account expects as signature: `keys` each sign the digest of
    /// `payload` and `rule_ids`.
    pub fn sign(
        &self,
        account: &Address,
        payload: &BytesN<32>,
        rule_ids: &[u32],
        keys: &[&SigningKey],
    ) -> AuthPayload {
        let context_rule_ids = Vec::from_slice(&self.e, rule_ids);
        let digest = AuthDigestPreimage {
            account: account.clone(),
            signature_payload: payload.clone(),
            context_rule_ids: context_rule_ids.clone(),
        }
        .digest(&self.e);

        let mut signers = Map::new(&self.e);
        for key in keys {
            let signature = key.sign(&digest.to_array()).to_bytes();
            signers.set(self.signer(key), Bytes::from_array(&self.e, &signature));
        }
        AuthPayload { signers, context_rule_ids }
    }

    /// A signed authorization entry of `account` for the invocation tree
    /// `root`. `rule_ids` has one id per invocation in the tree, root first.
    pub fn entry(
        &self,
        account: &Address,
        root: SorobanAuthorizedInvocation,
        rule_ids: &[u32],
        keys: &[&SigningKey],
    ) -> SorobanAuthorizationEntry {
        let nonce = self.nonce.get();
        self.nonce.set(nonce + 1);
        let expiration = self.e.ledger().sequence() + 100;

        let payload = self.payload(nonce, expiration, &root);
        let signature = self.to_scval(self.sign(account, &payload, rule_ids, keys));
        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: account.into(),
                nonce,
                signature_expiration_ledger: expiration,
                signature,
            }),
            root_invocation: root,
        }
    }

    /// Submits `batch(ops, keeper)`, authorized through rule `rule_id` by
    /// `keys`, the way a transaction does.
    pub fn batch(
        &self,
        account: &Address,
        ops: &[Op],
        keeper: u32,
        rule_id: u32,
        keys: &[&SigningKey],
    ) -> Result<Vec<Val>, Error> {
        let ops = Vec::from_slice(&self.e, ops);
        let root = self.batch_invocation(account, &ops, keeper);
        self.e.set_auths(&[self.entry(account, root, &[rule_id], keys)]);
        flatten(self.client(account).try_batch(&ops, &keeper))
    }

    /// Calls `__check_auth` directly with `contexts`, signed for `rule_ids`
    /// by `keys`. Returns the contract error code on failure.
    pub fn check_auth(
        &self,
        account: &Address,
        contexts: &[Context],
        rule_ids: &[u32],
        keys: &[&SigningKey],
    ) -> Result<(), u32> {
        let payload = BytesN::from_array(&self.e, &[42u8; 32]);
        let signature = self.sign(account, &payload, rule_ids, keys);
        let result = self.e.try_invoke_contract_check_auth::<AccountError>(
            account,
            &payload,
            signature.into_val(&self.e),
            &Vec::from_slice(&self.e, contexts),
        );
        match result {
            Ok(()) => Ok(()),
            Err(Ok(error)) => Err(error as u32),
            Err(Err(InvokeError::Contract(code))) => Err(code),
            Err(Err(InvokeError::Abort)) => Err(0),
        }
    }

    /// The context of a call to `batch(ops, keeper)` on `account`.
    pub fn batch_context(&self, account: &Address, ops: &[Op], keeper: u32) -> Context {
        Context::Contract(ContractContext {
            contract: account.clone(),
            fn_name: Symbol::new(&self.e, "batch"),
            args: vec![
                &self.e,
                Vec::from_slice(&self.e, ops).into_val(&self.e),
                keeper.into_val(&self.e),
            ],
        })
    }

    pub fn advance_ledgers(&self, count: u32) {
        self.e.ledger().with_mut(|ledger| ledger.sequence_number += count);
    }
}

// ################## HELPERS ##################

pub fn key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

pub fn invocation(
    contract: &Address,
    function: &str,
    args: StdVec<ScVal>,
    sub_invocations: StdVec<SorobanAuthorizedInvocation>,
) -> SorobanAuthorizedInvocation {
    SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: contract.into(),
            function_name: function.try_into().unwrap(),
            args: args.try_into().unwrap(),
        }),
        sub_invocations: sub_invocations.try_into().unwrap(),
    }
}

/// Turns the result of a client's `try_` call into the value or the error.
pub fn flatten<T, C: core::fmt::Debug>(
    result: Result<Result<T, C>, Result<Error, InvokeError>>,
) -> Result<T, Error> {
    match result {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => panic!("unexpected return value: {error:?}"),
        Err(Ok(error)) => Err(error),
        Err(Err(error)) => panic!("unexpected failure: {error:?}"),
    }
}

pub fn account_error(error: AccountError) -> Error {
    Error::from_contract_error(error as u32)
}

pub fn library_error(error: SmartAccountError) -> Error {
    Error::from_contract_error(error as u32)
}

/// What the caller of a contract sees when the account refuses to authorize
/// something inside the call. The host reports every failure that is not the
/// called contract's own error this way, and hides the reason: the tests in
/// `check_auth.rs` call the account's check directly to see it.
pub fn not_authorized() -> Error {
    use soroban_sdk::xdr::{ScErrorCode, ScErrorType};
    Error::from_type_and_code(ScErrorType::Context, ScErrorCode::InvalidAction)
}

pub fn as_u32(e: &Env, value: Val) -> u32 {
    u32::try_from_val(e, &value).unwrap()
}

pub fn name(e: &Env, text: &str) -> String {
    String::from_str(e, text)
}
