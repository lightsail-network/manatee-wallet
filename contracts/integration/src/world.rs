//! One ledger with every contract in it, and the plumbing to use them as a
//! wallet does: create an account through the deployer, build signed
//! authorization entries, submit calls.
use std::cell::Cell;

use ed25519_dalek::{Signer as _, SigningKey as Ed25519Key};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::{
        Hash as XdrHash, HashIdPreimage, HashIdPreimageSorobanAuthorization,
        HashIdPreimageSorobanAuthorizationWithAddress, InvokeContractArgs, Limits, ScVal,
        SorobanAddressCredentials, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
        SorobanAuthorizedInvocation, SorobanCredentials, ToXdr, WriteXdr,
    },
    Address, Bytes, BytesN, Env, Error, IntoVal, InvokeError, Map, String, Symbol, TryFromVal, Val,
    Vec,
};

use crate::keys::{sha256, MlDsaKey, Passkey, SignerKey};

pub mod account {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/manatee_account.wasm");
}
pub mod deployer {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/manatee_deployer.wasm");
}
pub mod index {
    soroban_sdk::contractimport!(
        file = "../target/wasm32v1-none/release/manatee_recovery_index.wasm"
    );
}
pub mod mldsa {
    soroban_sdk::contractimport!(
        file = "../target/wasm32v1-none/release/manatee_mldsa_verifier.wasm"
    );
}
pub mod policy {
    soroban_sdk::contractimport!(
        file = "../target/wasm32v1-none/release/manatee_fixture_threshold_policy.wasm"
    );
}
pub mod webauthn {
    soroban_sdk::contractimport!(file = "fixtures/oz_webauthn_verifier.wasm");
}
pub mod webauthn_mldsa {
    soroban_sdk::contractimport!(
        file = "../target/wasm32v1-none/release/manatee_webauthn_mldsa_verifier.wasm"
    );
}
pub mod key_registry {
    soroban_sdk::contractimport!(
        file = "../target/wasm32v1-none/release/manatee_key_registry.wasm"
    );
}

pub const DEPLOY_DOMAIN: &[u8] = b"manatee-wallet/deploy/v1";
pub const INDEX_DOMAIN: &[u8] = b"manatee-wallet/recovery-index/v1";

pub struct World {
    pub e: Env,
    /// Hash of the uploaded account code.
    pub account_code: BytesN<32>,
    pub deployer: Address,
    pub index: Address,
    pub mldsa: Address,
    pub webauthn: Address,
    pub policy: Address,
    /// The verifier of passkeys whose key is ML-DSA.
    pub webauthn_mldsa: Address,
    /// Where those passkeys' public keys are kept.
    pub key_registry: Address,
    /// A Stellar asset contract, standing in for XLM.
    pub token: Address,
    token_admin: Address,
    nonce: Cell<i64>,
    /// XDR size of the authorization entry made last.
    pub last_entry_size: Cell<usize>,
    /// Makes entries with the newer credential type, whose payload also
    /// covers the address that authorizes.
    pub address_v2: Cell<bool>,
}

/// A wallet as the first release creates it: rule 0 is a passkey, rule 1 the
/// recovery code, and the recovery code is in the index.
pub struct Wallet {
    pub address: Address,
    pub passkey: Passkey,
    pub recovery: MlDsaKey,
    pub lookup: Ed25519Key,
}

/// The network of the fixed world.
pub const FIXED_NETWORK: &str = "Test SDF Network ; September 2015";
/// The ledger the fixed world is at.
pub const FIXED_LEDGER: u32 = 100;

/// The contract address with an id of 32 equal bytes.
pub fn contract_address(e: &Env, byte: u8) -> Address {
    use soroban_sdk::xdr::{ContractId, ScAddress};
    let address = ScAddress::Contract(ContractId(XdrHash([byte; 32])));
    Address::try_from_val(e, &ScVal::Address(address)).unwrap()
}

/// Gives the ledger mainnet's entry lifetimes (2026-12-06): a new persistent
/// entry lives 120 days, and nothing can be extended past 180 days. The
/// test environment's own defaults are far shorter, which makes contracts
/// extend lifetimes, and pay rent, where they would not on the network.
fn mainnet_lifetimes(e: &Env) {
    e.ledger().with_mut(|ledger| {
        ledger.min_persistent_entry_ttl = 2_073_600;
        ledger.min_temp_entry_ttl = 17_280;
        ledger.max_entry_ttl = 3_110_400;
    });
}

impl World {
    pub fn new() -> Self {
        let e = Env::default();
        mainnet_lifetimes(&e);
        let account_code = e.deployer().upload_contract_wasm(account::WASM);
        let deployer = e.register(deployer::WASM, ());
        let index = e.register(index::WASM, ());
        let mldsa = e.register(mldsa::WASM, ());
        let webauthn = e.register(webauthn::WASM, ());
        let policy = e.register(policy::WASM, ());
        let webauthn_mldsa = e.register(webauthn_mldsa::WASM, ());
        let key_registry = e.register(key_registry::WASM, ());
        Self::assemble(
            e,
            account_code,
            [deployer, index, mldsa, webauthn, policy, webauthn_mldsa, key_registry],
        )
    }

    /// A world that is the same on every run and for every implementation:
    /// a known network and ledger, and the contracts at known addresses.
    /// The test vectors in `spec/vectors` are made in it.
    pub fn fixed() -> Self {
        let e = Env::default();
        mainnet_lifetimes(&e);
        e.ledger().with_mut(|ledger| {
            ledger.network_id = sha256(FIXED_NETWORK.as_bytes());
            ledger.sequence_number = FIXED_LEDGER;
        });
        let account_code = e.deployer().upload_contract_wasm(account::WASM);
        let index = e.register_at(&contract_address(&e, 0x11), index::WASM, ());
        let deployer = e.register_at(&contract_address(&e, 0x22), deployer::WASM, ());
        let mldsa = e.register_at(&contract_address(&e, 0x33), mldsa::WASM, ());
        let webauthn = e.register_at(&contract_address(&e, 0x44), webauthn::WASM, ());
        let policy = e.register_at(&contract_address(&e, 0x55), policy::WASM, ());
        let webauthn_mldsa = e.register_at(&contract_address(&e, 0x66), webauthn_mldsa::WASM, ());
        let key_registry = e.register_at(&contract_address(&e, 0x77), key_registry::WASM, ());
        Self::assemble(
            e,
            account_code,
            [deployer, index, mldsa, webauthn, policy, webauthn_mldsa, key_registry],
        )
    }

    /// `contracts`: deployer, index, ML-DSA verifier, P-256 passkey verifier, policy,
    /// ML-DSA passkey verifier, key registry.
    fn assemble(e: Env, account_code: BytesN<32>, contracts: [Address; 7]) -> Self {
        let [deployer, index, mldsa, webauthn, policy, webauthn_mldsa, key_registry] = contracts;
        let token_admin = Address::generate(&e);
        let token = e.register_stellar_asset_contract_v2(token_admin.clone()).address();

        World {
            e,
            account_code,
            deployer,
            index,
            mldsa,
            webauthn,
            policy,
            webauthn_mldsa,
            key_registry,
            token,
            token_admin,
            nonce: Cell::new(1),
            last_entry_size: Cell::new(0),
            address_v2: Cell::new(false),
        }
    }

    // ################## CLIENTS ##################

    pub fn account(&self, address: &Address) -> account::Client<'static> {
        account::Client::new(&self.e, address)
    }

    pub fn deployer(&self) -> deployer::Client<'static> {
        deployer::Client::new(&self.e, &self.deployer)
    }

    pub fn index(&self) -> index::Client<'static> {
        index::Client::new(&self.e, &self.index)
    }

    pub fn key_registry(&self) -> key_registry::Client<'static> {
        key_registry::Client::new(&self.e, &self.key_registry)
    }

    pub fn token(&self) -> TokenClient<'static> {
        TokenClient::new(&self.e, &self.token)
    }

    /// Gives `to` some of the token. The issuer's authorization is the one
    /// thing these tests do not sign for real.
    pub fn fund(&self, to: &Address, amount: i128) {
        self.e.mock_all_auths();
        StellarAssetClient::new(&self.e, &self.token).mint(to, &amount);
        self.e.set_auths(&[]);
        let _ = &self.token_admin;
    }

    // ################## BUILDING OPERATIONS ##################

    pub fn name(&self, text: &str) -> String {
        String::from_str(&self.e, text)
    }

    /// An operation adding a `Default` rule without expiry.
    pub fn add_rule(&self, name: &str, keys: &[&dyn SignerKey]) -> account::Op {
        self.add_rule_with_threshold(name, keys, None)
    }

    pub fn add_rule_with_threshold(
        &self,
        name: &str,
        keys: &[&dyn SignerKey],
        threshold: Option<u32>,
    ) -> account::Op {
        let mut signers = Vec::new(&self.e);
        for key in keys {
            signers.push_back(key.signer(self));
        }
        let mut policies: Map<Address, Val> = Map::new(&self.e);
        if let Some(threshold) = threshold {
            policies.set(
                self.policy.clone(),
                policy::SimpleThresholdAccountParams { threshold }.into_val(&self.e),
            );
        }
        account::Op::AddRule(
            account::ContextRuleType::Default,
            self.name(name),
            None,
            signers,
            policies,
        )
    }

    /// The digest a lookup key signs to register `account`, computed the way
    /// a wallet does, without asking the contract.
    pub fn registration_digest(&self, account: &Address) -> [u8; 32] {
        let mut preimage = INDEX_DOMAIN.to_vec();
        preimage.extend(self.index.clone().to_xdr(&self.e).iter());
        preimage.extend(account.clone().to_xdr(&self.e).iter());
        sha256(&preimage)
    }

    /// An operation that stores `public_key` in the key registry.
    pub fn register_key_op(&self, public_key: &[u8]) -> account::Op {
        account::Op::Call(
            self.key_registry.clone(),
            Symbol::new(&self.e, "register"),
            vec![&self.e, Bytes::from_slice(&self.e, public_key).into_val(&self.e)],
        )
    }

    /// An operation that registers `lookup` for `account` in the index.
    pub fn register_op(&self, lookup: &Ed25519Key, account: &Address) -> account::Op {
        let signature = lookup.sign(&self.registration_digest(account)).to_bytes();
        account::Op::Call(
            self.index.clone(),
            Symbol::new(&self.e, "register"),
            vec![
                &self.e,
                BytesN::from_array(&self.e, lookup.verifying_key().as_bytes()).into_val(&self.e),
                account.into_val(&self.e),
                BytesN::from_array(&self.e, &signature).into_val(&self.e),
            ],
        )
    }

    // ################## CREATING ACCOUNTS ##################

    pub fn ephemeral_key(seed: u8) -> Ed25519Key {
        Ed25519Key::from_bytes(&[seed; 32])
    }

    pub fn public_key(&self, key: &Ed25519Key) -> BytesN<32> {
        BytesN::from_array(&self.e, key.verifying_key().as_bytes())
    }

    /// The address an account created with `ephemeral` gets.
    pub fn address_of(&self, ephemeral: &Ed25519Key) -> Address {
        self.deployer().address_of(&self.public_key(ephemeral))
    }

    /// The digest an ephemeral key signs, computed the way a wallet does.
    pub fn deployment_digest(
        &self,
        code: &BytesN<32>,
        ephemeral: &Ed25519Key,
        constructor_args: &Vec<Val>,
    ) -> [u8; 32] {
        let args_xdr: std::vec::Vec<u8> = constructor_args.clone().to_xdr(&self.e).iter().collect();
        let mut preimage = DEPLOY_DOMAIN.to_vec();
        preimage.extend(self.deployer.clone().to_xdr(&self.e).iter());
        preimage.extend_from_slice(ephemeral.verifying_key().as_bytes());
        preimage.extend_from_slice(&code.to_array());
        preimage.extend_from_slice(&sha256(&args_xdr));
        sha256(&preimage)
    }

    pub fn constructor_args(&self, ops: &[account::Op]) -> Vec<Val> {
        vec![&self.e, Vec::from_slice(&self.e, ops).into_val(&self.e)]
    }

    /// Creates an account from `ops` through the deployer, with no
    /// authorization from anyone: only the ephemeral key's signature.
    pub fn deploy(&self, ephemeral: &Ed25519Key, ops: &[account::Op]) -> Result<Address, Error> {
        self.deploy_args(ephemeral, &self.constructor_args(ops))
    }

    /// The same, with the constructor arguments already encoded.
    pub fn deploy_args(&self, ephemeral: &Ed25519Key, args: &Vec<Val>) -> Result<Address, Error> {
        let digest = self.deployment_digest(&self.account_code, ephemeral, args);
        let signature = BytesN::from_array(&self.e, &ephemeral.sign(&digest).to_bytes());

        self.e.set_auths(&[]);
        flatten(self.deployer().try_deploy(
            &self.account_code,
            &self.public_key(ephemeral),
            args,
            &signature,
        ))
    }

    /// Creates the wallet of the first release: a passkey, a recovery code
    /// and its registration, in one transaction.
    pub fn create_wallet(&self, seed: u8) -> Wallet {
        let ephemeral = Self::ephemeral_key(seed);
        let address = self.address_of(&ephemeral);
        let passkey = Passkey::new(seed);
        let recovery = MlDsaKey::recovery(seed);
        let lookup = Ed25519Key::from_bytes(&[seed ^ 0x55; 32]);

        let ops = [
            self.add_rule("manatee#01", &[&passkey]),
            self.add_rule("recovery", &[&recovery]),
            self.register_op(&lookup, &address),
        ];
        let deployed = self.deploy(&ephemeral, &ops).unwrap();
        assert_eq!(deployed, address);

        Wallet { address, passkey, recovery, lookup }
    }

    // ################## AUTHORIZING ##################

    pub fn to_scval<T: IntoVal<Env, Val>>(&self, value: T) -> ScVal {
        ScVal::try_from_val(&self.e, &value.into_val(&self.e)).unwrap()
    }

    /// The payload the host derives for an entry with the newer credential
    /// type.
    pub fn payload_v2(
        &self,
        account: &Address,
        nonce: i64,
        expiration: u32,
        root: &SorobanAuthorizedInvocation,
    ) -> [u8; 32] {
        let preimage = HashIdPreimage::SorobanAuthorizationWithAddress(
            HashIdPreimageSorobanAuthorizationWithAddress {
                network_id: XdrHash(self.e.ledger().network_id().to_array()),
                nonce,
                signature_expiration_ledger: expiration,
                address: account.into(),
                invocation: root.clone(),
            },
        );
        sha256(&preimage.to_xdr(Limits::none()).unwrap())
    }

    /// The payload the host derives for an authorization entry.
    pub fn payload(
        &self,
        nonce: i64,
        expiration: u32,
        root: &SorobanAuthorizedInvocation,
    ) -> [u8; 32] {
        let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: XdrHash(self.e.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger: expiration,
            invocation: root.clone(),
        });
        sha256(&preimage.to_xdr(Limits::none()).unwrap())
    }

    /// The digest signers sign: the hash of the account, the host's payload
    /// and the chosen rules, as `stellar-accounts` defines it.
    pub fn auth_digest(&self, account: &Address, payload: &[u8; 32], rule_ids: &[u32]) -> [u8; 32] {
        let preimage = account::AuthDigestPreimage {
            account: account.clone(),
            signature_payload: BytesN::from_array(&self.e, payload),
            context_rule_ids: Vec::from_slice(&self.e, rule_ids),
        };
        let xdr: std::vec::Vec<u8> = preimage.to_xdr(&self.e).iter().collect();
        sha256(&xdr)
    }

    /// A signed authorization entry of `account` for the invocation tree
    /// `root`. `rule_ids` has one id per invocation in the tree, root first.
    pub fn entry(
        &self,
        account: &Address,
        root: SorobanAuthorizedInvocation,
        rule_ids: &[u32],
        keys: &[&dyn SignerKey],
    ) -> SorobanAuthorizationEntry {
        let nonce = self.nonce.get();
        self.nonce.set(nonce + 1);
        let expiration = self.e.ledger().sequence() + 100;

        let payload = if self.address_v2.get() {
            self.payload_v2(account, nonce, expiration, &root)
        } else {
            self.payload(nonce, expiration, &root)
        };
        let digest = self.auth_digest(account, &payload, rule_ids);
        let mut signers = Map::new(&self.e);
        for key in keys {
            signers.set(key.signer(self), key.sign(self, &digest));
        }
        let signature = self.to_scval(account::AuthPayload {
            signers,
            context_rule_ids: Vec::from_slice(&self.e, rule_ids),
        });

        let credentials = SorobanAddressCredentials {
            address: account.into(),
            nonce,
            signature_expiration_ledger: expiration,
            signature,
        };
        let entry = SorobanAuthorizationEntry {
            credentials: if self.address_v2.get() {
                SorobanCredentials::AddressV2(credentials)
            } else {
                SorobanCredentials::Address(credentials)
            },
            root_invocation: root,
        };
        self.last_entry_size.set(entry.to_xdr(Limits::none()).unwrap().len());
        entry
    }

    /// Calls `function` on `contract`, with `account` authorizing exactly
    /// that call through rule `rule_id`, signed by `keys`.
    pub fn call_as(
        &self,
        account: &Address,
        rule_id: u32,
        keys: &[&dyn SignerKey],
        contract: &Address,
        function: &str,
        args: Vec<Val>,
    ) -> Result<Val, Error> {
        let sc_args: std::vec::Vec<ScVal> = args.iter().map(|arg| self.to_scval(arg)).collect();
        let root = invocation(contract, function, sc_args, std::vec![]);
        self.e.set_auths(&[self.entry(account, root, &[rule_id], keys)]);
        flatten(self.e.try_invoke_contract::<Val, Error>(
            contract,
            &Symbol::new(&self.e, function),
            args,
        ))
    }

    /// Submits `batch(ops, keeper)`, signed through the keeper by `keys`.
    pub fn batch(
        &self,
        account: &Address,
        ops: &[account::Op],
        keeper: u32,
        keys: &[&dyn SignerKey],
    ) -> Result<Vec<Val>, Error> {
        let ops = Vec::from_slice(&self.e, ops);
        let args: Vec<Val> = vec![&self.e, ops.into_val(&self.e), keeper.into_val(&self.e)];
        let result = self.call_as(account, keeper, keys, account, "batch", args)?;
        Ok(Vec::<Val>::try_from_val(&self.e, &result).unwrap())
    }

    /// Transfers `amount` of the token out of `account`.
    pub fn pay(
        &self,
        account: &Address,
        rule_id: u32,
        keys: &[&dyn SignerKey],
        to: &Address,
        amount: i128,
    ) -> Result<(), Error> {
        let args: Vec<Val> = vec![
            &self.e,
            account.into_val(&self.e),
            to.into_val(&self.e),
            amount.into_val(&self.e),
        ];
        self.call_as(account, rule_id, keys, &self.token, "transfer", args).map(|_| ())
    }

    /// Every rule of the account, read page by page.
    pub fn rules(&self, account: &Address) -> std::vec::Vec<account::ContextRule> {
        let client = self.account(account);
        let mut out = std::vec::Vec::new();
        let mut start = 0;
        loop {
            let page = client.get_context_rules(&start, &4);
            out.extend(page.rules.iter());
            if page.next_id >= page.end_id {
                return out;
            }
            start = page.next_id;
        }
    }

    pub fn advance_ledgers(&self, count: u32) {
        self.e.ledger().with_mut(|ledger| ledger.sequence_number += count);
    }

    /// Extends the code and instance of every shared contract, and the code
    /// the accounts run, to the longest lifetime the ledger allows: what
    /// somebody has to do on the network every few months. `any_account` is
    /// any account, they all run the same code entry.
    pub fn renew_shared_code(&self, any_account: &Address) {
        let longest = self.e.storage().max_ttl();
        let deployer = self.e.deployer();
        self.e.as_contract(&self.token, || {
            for contract in [&self.deployer, &self.index, &self.mldsa, &self.webauthn, &self.policy]
            {
                deployer.extend_ttl(contract.clone(), longest, longest);
            }
            deployer.extend_ttl_for_code(any_account.clone(), longest, longest);
        });
    }
}

pub fn invocation(
    contract: &Address,
    function: &str,
    args: std::vec::Vec<ScVal>,
    sub_invocations: std::vec::Vec<SorobanAuthorizedInvocation>,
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

/// Turns the result of a `try_` call into the value or the error.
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

/// What a caller sees when something inside the call failed with an error
/// that is not the called contract's own, such as a refused authorization.
pub fn host_failure() -> Error {
    use soroban_sdk::xdr::{ScErrorCode, ScErrorType};
    Error::from_type_and_code(ScErrorType::Context, ScErrorCode::InvalidAction)
}
