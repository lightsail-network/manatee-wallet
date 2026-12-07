//! `__check_auth` called directly, to see exactly which rule refuses what.
//! The host turns every refusal into the same error, so the tests that go
//! through real transactions (see `keeper.rs`) cannot tell them apart.
extern crate std;

use soroban_sdk::{
    auth::{
        Context, ContractContext, ContractExecutable, CreateContractHostFnContext,
        CreateContractWithConstructorHostFnContext,
    },
    testutils::storage::Instance as _,
    vec, Address, BytesN, ContractExecutableRef, IntoVal, String, Symbol, Vec,
};
use stellar_accounts::smart_account::{
    ContextRuleType, SmartAccountError, SMART_ACCOUNT_EXTEND_AMOUNT, SMART_ACCOUNT_TTL_THRESHOLD,
};

use super::{key, world, World};
use crate::{AccountError, Op};

/// Rule 0: key 1, permanent. Rule 1: key 2, permanent. Rule 2: key 3,
/// expires. Rule 3: key 4, limited to calls to the account itself.
fn account(w: &World) -> Address {
    let later = w.e.ledger().sequence() + 100_000;
    let account = w.create(&[
        w.add_rule("manatee#01", &[&key(1)]),
        w.add_rule("manatee#02", &[&key(2)]),
        w.add_rule_with(ContextRuleType::Default, "session", Some(later), &[&key(3)], None),
    ]);
    let limited = w.add_rule_with(
        ContextRuleType::CallContract(account.clone()),
        "self only",
        None,
        &[&key(4)],
        None,
    );
    w.batch(&account, &[limited], 0, 0, &[&key(1)]).unwrap();
    account
}

fn call(w: &World, contract: &Address, function: &str) -> Context {
    Context::Contract(ContractContext {
        contract: contract.clone(),
        fn_name: Symbol::new(&w.e, function),
        args: vec![&w.e],
    })
}

fn code(error: AccountError) -> Result<(), u32> {
    Err(error as u32)
}

#[test]
fn a_batch_alone_signed_with_its_keeper_passes() {
    let w = world();
    let account = account(&w);

    assert_eq!(
        w.check_auth(&account, &[w.batch_context(&account, &[], 0)], &[0], &[&key(1)]),
        Ok(())
    );
    assert_eq!(
        w.check_auth(&account, &[w.batch_context(&account, &[], 1)], &[1], &[&key(2)]),
        Ok(())
    );
    let ops = [Op::RemoveRule(1)];
    assert_eq!(
        w.check_auth(&account, &[w.batch_context(&account, &ops, 0)], &[0], &[&key(1)]),
        Ok(())
    );
}

#[test]
fn calls_to_other_contracts_are_not_restricted() {
    let w = world();
    let account = account(&w);
    let other = call(&w, &w.target, "poke");

    // Any number of them, with any rule that the library accepts.
    assert_eq!(w.check_auth(&account, core::slice::from_ref(&other), &[0], &[&key(1)]), Ok(()));
    assert_eq!(
        w.check_auth(
            &account,
            &[other.clone(), other.clone(), other.clone()],
            &[0, 1, 2],
            &[&key(1), &key(2), &key(3)]
        ),
        Ok(())
    );
    assert_eq!(w.check_auth(&account, &[other], &[2], &[&key(3)]), Ok(()));
}

/// Every way an account can be asked to authorize the creation of a
/// contract: from uploaded code or from a reference to code, without or with
/// constructor arguments.
fn creations(w: &World) -> [Context; 4] {
    let code = ContractExecutable::Wasm(BytesN::from_array(&w.e, &[1u8; 32]));
    let reference = ContractExecutable::ExternalRef(ContractExecutableRef {
        owner: w.target.clone(),
        tag: String::from_str(&w.e, "stable"),
    });
    let salt = BytesN::from_array(&w.e, &[2u8; 32]);
    [
        Context::CreateContractHostFn(CreateContractHostFnContext {
            executable: code.clone(),
            salt: salt.clone(),
        }),
        Context::CreateContractHostFn(CreateContractHostFnContext {
            executable: reference.clone(),
            salt: salt.clone(),
        }),
        Context::CreateContractWithCtorHostFn(CreateContractWithConstructorHostFnContext {
            executable: code,
            salt: salt.clone(),
            constructor_args: vec![&w.e, 7u32.into_val(&w.e)],
        }),
        Context::CreateContractWithCtorHostFn(CreateContractWithConstructorHostFnContext {
            executable: reference,
            salt,
            constructor_args: vec![&w.e],
        }),
    ]
}

#[test]
fn creating_a_contract_is_not_restricted() {
    let w = world();
    let account = account(&w);

    for create in creations(&w) {
        assert_eq!(
            w.check_auth(&account, core::slice::from_ref(&create), &[0], &[&key(1)]),
            Ok(())
        );
        assert_eq!(
            w.check_auth(&account, &[create, call(&w, &w.target, "poke")], &[0, 0], &[&key(1)]),
            Ok(())
        );
    }
}

#[test]
fn a_batch_next_to_a_contract_creation_is_refused() {
    let w = world();
    let account = account(&w);
    let batch = w.batch_context(&account, &[], 0);
    let expected = code(AccountError::SelfCallNotAlone);

    for create in creations(&w) {
        assert_eq!(
            w.check_auth(&account, &[batch.clone(), create.clone()], &[0, 0], &[&key(1)]),
            expected
        );
        assert_eq!(w.check_auth(&account, &[create, batch.clone()], &[0, 0], &[&key(1)]), expected);
    }
}

#[test]
fn a_batch_next_to_another_call_is_refused() {
    let w = world();
    let account = account(&w);
    let batch = w.batch_context(&account, &[], 0);
    let other = call(&w, &w.target, "poke");

    let expected = code(AccountError::SelfCallNotAlone);
    assert_eq!(
        w.check_auth(&account, &[batch.clone(), other.clone()], &[0, 0], &[&key(1)]),
        expected
    );
    // Wherever in the list the batch is.
    assert_eq!(
        w.check_auth(&account, &[other.clone(), batch.clone()], &[0, 0], &[&key(1)]),
        expected
    );
    assert_eq!(
        w.check_auth(&account, &[other.clone(), batch, other], &[0, 0, 0], &[&key(1)]),
        expected
    );
}

#[test]
fn two_batches_together_are_refused() {
    let w = world();
    let account = account(&w);
    let first = w.batch_context(&account, &[], 0);
    let second = w.batch_context(&account, &[], 1);

    assert_eq!(
        w.check_auth(&account, &[first.clone(), second], &[0, 1], &[&key(1), &key(2)]),
        code(AccountError::SelfCallNotAlone)
    );
    assert_eq!(
        w.check_auth(&account, &[first.clone(), first], &[0, 0], &[&key(1)]),
        code(AccountError::SelfCallNotAlone)
    );
}

#[test]
fn a_call_to_the_account_that_is_not_a_batch_is_refused() {
    let w = world();
    let account = account(&w);
    let expected = code(AccountError::SelfCallUnknown);

    for function in ["upgrade", "add_context_rule", "remove_context_rule", "version", "Batch"] {
        assert_eq!(
            w.check_auth(&account, &[call(&w, &account, function)], &[0], &[&key(1)]),
            expected,
            "{function}"
        );
    }
}

#[test]
fn another_function_with_the_arguments_of_a_batch_is_refused() {
    let w = world();
    let account = account(&w);
    let ops: Vec<Op> = vec![&w.e];

    for function in ["upgrade", "batch2", "Batch", "batc"] {
        let context = Context::Contract(ContractContext {
            contract: account.clone(),
            fn_name: Symbol::new(&w.e, function),
            args: vec![&w.e, ops.clone().into_val(&w.e), 0u32.into_val(&w.e)],
        });
        assert_eq!(
            w.check_auth(&account, &[context], &[0], &[&key(1)]),
            code(AccountError::SelfCallUnknown),
            "{function}"
        );
    }
}

#[test]
fn a_batch_with_other_arguments_is_refused() {
    let w = world();
    let account = account(&w);
    let expected = code(AccountError::SelfCallUnknown);
    let ops: Vec<Op> = vec![&w.e];
    let batch = |args| {
        Context::Contract(ContractContext {
            contract: account.clone(),
            fn_name: Symbol::new(&w.e, "batch"),
            args,
        })
    };

    // No keeper.
    let one = batch(vec![&w.e, ops.clone().into_val(&w.e)]);
    assert_eq!(w.check_auth(&account, &[one], &[0], &[&key(1)]), expected);
    // One argument too many.
    let three =
        batch(vec![&w.e, ops.clone().into_val(&w.e), 0u32.into_val(&w.e), 0u32.into_val(&w.e)]);
    assert_eq!(w.check_auth(&account, &[three], &[0], &[&key(1)]), expected);
    // A keeper that is not a u32.
    let wrong_type = batch(vec![&w.e, ops.clone().into_val(&w.e), 0u64.into_val(&w.e)]);
    assert_eq!(w.check_auth(&account, &[wrong_type], &[0], &[&key(1)]), expected);
    // The arguments in the other order.
    let swapped = batch(vec![&w.e, 0u32.into_val(&w.e), ops.into_val(&w.e)]);
    assert_eq!(w.check_auth(&account, &[swapped], &[0], &[&key(1)]), expected);
}

#[test]
fn a_batch_signed_with_a_rule_other_than_its_keeper_is_refused() {
    let w = world();
    let account = account(&w);
    let expected = code(AccountError::KeeperNotSigner);

    // Signed with rule 0, keeper rule 1, and the other way round.
    assert_eq!(
        w.check_auth(&account, &[w.batch_context(&account, &[], 1)], &[0], &[&key(1)]),
        expected
    );
    assert_eq!(
        w.check_auth(&account, &[w.batch_context(&account, &[], 0)], &[1], &[&key(2)]),
        expected
    );
    // A keeper that does not exist, signed with a rule that does.
    assert_eq!(
        w.check_auth(&account, &[w.batch_context(&account, &[], 9)], &[0], &[&key(1)]),
        expected
    );
}

#[test]
fn a_keeper_that_expires_or_is_limited_is_refused() {
    let w = world();
    let account = account(&w);
    let expected = code(AccountError::KeeperNotPermanent);

    // Rule 2 is valid now but expires.
    assert_eq!(
        w.check_auth(&account, &[w.batch_context(&account, &[], 2)], &[2], &[&key(3)]),
        expected
    );
    // Rule 3 may authorize calls to the account, and nothing else.
    assert_eq!(
        w.check_auth(&account, &[w.batch_context(&account, &[], 3)], &[3], &[&key(4)]),
        expected
    );
}

#[test]
fn the_library_check_still_decides_first() {
    let w = world();
    let account = account(&w);
    let batch = w.batch_context(&account, &[], 0);

    // Signed by a key that is not in the rule, alone or next to the right
    // one.
    assert_eq!(
        w.check_auth(&account, core::slice::from_ref(&batch), &[0], &[&key(9)]),
        Err(SmartAccountError::UnvalidatedContext as u32)
    );
    assert_eq!(
        w.check_auth(&account, core::slice::from_ref(&batch), &[0], &[&key(1), &key(9)]),
        Err(SmartAccountError::UnauthorizedSigner as u32)
    );
    // Not signed at all.
    assert_eq!(
        w.check_auth(&account, core::slice::from_ref(&batch), &[0], &[]),
        Err(SmartAccountError::UnvalidatedContext as u32)
    );
    // No rule chosen for the context.
    assert_eq!(
        w.check_auth(&account, core::slice::from_ref(&batch), &[], &[&key(1)]),
        Err(SmartAccountError::ContextRuleIdsLengthMismatch as u32)
    );
    // An expired rule, for a call elsewhere.
    w.advance_ledgers(100_001);
    assert_eq!(
        w.check_auth(&account, &[call(&w, &w.target, "poke")], &[2], &[&key(3)]),
        Err(SmartAccountError::UnvalidatedContext as u32)
    );
}

#[test]
fn a_successful_check_keeps_the_account_alive() {
    let w = world();
    let account = account(&w);
    let ttl = || w.e.as_contract(&account, || w.e.storage().instance().get_ttl());

    // Let the account's lifetime run down below the threshold.
    let start = ttl();
    assert!(start > SMART_ACCOUNT_TTL_THRESHOLD);
    w.advance_ledgers(start - SMART_ACCOUNT_TTL_THRESHOLD + 10);
    assert!(ttl() < SMART_ACCOUNT_TTL_THRESHOLD);

    w.check_auth(&account, &[call(&w, &w.target, "poke")], &[0], &[&key(1)]).unwrap();

    assert_eq!(ttl(), SMART_ACCOUNT_EXTEND_AMOUNT);
}
