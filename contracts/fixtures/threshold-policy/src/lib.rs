//! Test fixture: the OpenZeppelin simple threshold policy, wrapped in a
//! contract the way the library's example does. The integration tests use
//! it to build "2 of 3" rules. Manatee Wallet does not deploy this build.
//! Adapted from OpenZeppelin Stellar Contracts, Copyright (c) 2024
//! OpenZeppelin, under the MIT licence in `contracts/LICENSE-OpenZeppelin`.
#![no_std]

use soroban_sdk::{auth::Context, contract, contractimpl, Address, Env, Vec};
use stellar_accounts::{
    policies::{
        simple_threshold::{self, SimpleThresholdAccountParams},
        Policy,
    },
    smart_account::{ContextRule, Signer},
};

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
