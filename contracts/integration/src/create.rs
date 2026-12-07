//! Creating accounts through the deployer, with no authorization from
//! anyone: the ephemeral key's signature is all there is.
use soroban_sdk::{testutils::Address as _, Address, Symbol};

use crate::{
    keys::{MlDsaKey, Passkey, SignerKey},
    world::{account, flatten, World},
};

#[test]
fn creates_a_wallet_in_one_transaction() {
    let w = World::new();

    let wallet = w.create_wallet(1);

    // Nobody's authorization was used.
    assert_eq!(w.e.auths(), std::vec![]);
    let client = w.account(&wallet.address);
    assert_eq!(client.version(), 1);
    assert_eq!(client.get_context_rules_count(), 2);

    let rules = w.rules(&wallet.address);
    assert_eq!(rules.len(), 2);
    assert_eq!((rules[0].id, rules[0].name.clone()), (0, w.name("manatee#01")));
    assert_eq!(rules[0].signers.len(), 1);
    assert_eq!(rules[0].signers.get_unchecked(0), wallet.passkey.signer(&w));
    assert_eq!((rules[1].id, rules[1].name.clone()), (1, w.name("recovery")));
    assert_eq!(rules[1].signers.get_unchecked(0), wallet.recovery.signer(&w));
    for rule in &rules {
        assert_eq!(rule.context_type, account::ContextRuleType::Default);
        assert_eq!(rule.valid_until, None);
        assert_eq!(rule.policies.len(), 0);
    }

    // The recovery code alone finds the account.
    assert_eq!(w.index().get(&w.public_key(&wallet.lookup)), Some(wallet.address.clone()));

    // Both keys sign from the first moment.
    w.batch(&wallet.address, &[], 0, &[&wallet.passkey]).unwrap();
    w.batch(&wallet.address, &[], 1, &[&wallet.recovery]).unwrap();
}

#[test]
fn the_address_is_known_before_anything_exists() {
    let w = World::new();
    let ephemeral = World::ephemeral_key(7);

    let address = w.address_of(&ephemeral);
    assert!(w.account(&address).try_version().is_err());

    let passkey = Passkey::new(7);
    let deployed = w.deploy(&ephemeral, &[w.add_rule("manatee#01", &[&passkey])]).unwrap();

    assert_eq!(deployed, address);
    assert_ne!(address, w.address_of(&World::ephemeral_key(8)));
}

#[test]
fn a_key_can_sign_for_the_account_before_it_exists() {
    let w = World::new();
    let ephemeral = World::ephemeral_key(9);
    let address = w.address_of(&ephemeral);
    let passkey = Passkey::new(9);
    let recovery = MlDsaKey::recovery(9);
    let no_ops = soroban_sdk::Vec::<account::Op>::new(&w.e);
    let empty_batch = |keeper: u32| {
        crate::world::invocation(
            &address,
            "batch",
            std::vec![w.to_scval(no_ops.clone()), w.to_scval(keeper)],
            std::vec![],
        )
    };

    // While the wallet is being created, each key signs an empty batch for
    // the account it is about to belong to.
    let passkey_check = w.entry(&address, empty_batch(0), &[0], &[&passkey]);
    let recovery_check = w.entry(&address, empty_batch(1), &[1], &[&recovery]);

    // Later the account is created, and the signatures made before hold.
    w.advance_ledgers(50);
    w.deploy(
        &ephemeral,
        &[w.add_rule("manatee#01", &[&passkey]), w.add_rule("recovery", &[&recovery])],
    )
    .unwrap();

    w.e.set_auths(&[passkey_check]);
    w.account(&address).batch(&no_ops, &0);
    w.e.set_auths(&[recovery_check]);
    w.account(&address).batch(&no_ops, &1);
}

#[test]
fn submitting_a_creation_twice_creates_one_account() {
    let w = World::new();
    let ephemeral = World::ephemeral_key(1);
    let passkey = Passkey::new(1);
    let ops = [w.add_rule("manatee#01", &[&passkey])];

    // Somebody sees the creation and submits it first.
    let address = w.deploy(&ephemeral, &ops).unwrap();
    let rules = w.rules(&address);

    // The owner's own submission then fails, and nothing has changed.
    assert!(w.deploy(&ephemeral, &ops).is_err());
    assert_eq!(w.rules(&address), rules);
    w.batch(&address, &[], 0, &[&passkey]).unwrap();
}

#[test]
fn nothing_else_can_be_created_at_the_address() {
    let w = World::new();
    let ephemeral = World::ephemeral_key(1);
    let owner = Passkey::new(1);
    let attacker = Passkey::new(66);
    let signed = w.constructor_args(&[w.add_rule("manatee#01", &[&owner])]);
    let wanted = w.constructor_args(&[w.add_rule("manatee#01", &[&attacker])]);

    // The attacker takes the owner's signature and swaps the configuration.
    let digest = w.deployment_digest(&w.account_code, &ephemeral, &signed);
    let signature = {
        use ed25519_dalek::Signer as _;
        soroban_sdk::BytesN::from_array(&w.e, &ephemeral.sign(&digest).to_bytes())
    };
    let result =
        w.deployer().try_deploy(&w.account_code, &w.public_key(&ephemeral), &wanted, &signature);

    assert!(result.is_err());
    assert!(w.account(&w.address_of(&ephemeral)).try_version().is_err());
}

#[test]
fn a_constructor_reaches_other_contracts_as_the_account() {
    let w = World::new();
    let ephemeral = World::ephemeral_key(3);
    let address = w.address_of(&ephemeral);
    let (first, second, third) =
        (MlDsaKey::recovery(31), MlDsaKey::recovery(32), MlDsaKey::recovery(33));
    let passkey = Passkey::new(3);

    // The threshold policy only installs itself for a caller that is the
    // account. Here the caller is the account's constructor, and no
    // authorization is supplied from outside.
    let ops = [
        w.add_rule("manatee#01", &[&passkey]),
        w.add_rule_with_threshold("recovery", &[&first, &second, &third], Some(2)),
    ];
    let deployed = w.deploy(&ephemeral, &ops).unwrap();

    assert_eq!(deployed, address);
    assert_eq!(w.e.auths(), std::vec![]);
    let rules = w.rules(&address);
    assert_eq!(rules[1].signers.len(), 3);
    assert_eq!(rules[1].policies.len(), 1);
    assert_eq!(rules[1].policies.get_unchecked(0), w.policy);
}

#[test]
fn creation_fails_as_a_whole_when_a_step_fails() {
    let w = World::new();
    let taken = w.create_wallet(1);
    let ephemeral = World::ephemeral_key(2);
    let address = w.address_of(&ephemeral);
    let passkey = Passkey::new(2);

    // The second wallet tries to reuse the first one's recovery lookup key.
    let ops = [w.add_rule("manatee#01", &[&passkey]), w.register_op(&taken.lookup, &address)];

    assert!(w.deploy(&ephemeral, &ops).is_err());
    assert!(w.account(&address).try_version().is_err());
    assert_eq!(w.index().get(&w.public_key(&taken.lookup)), Some(taken.address));
}

#[test]
fn an_account_without_a_permanent_rule_is_not_created() {
    let w = World::new();
    let ephemeral = World::ephemeral_key(4);

    assert!(w.deploy(&ephemeral, &[]).is_err());

    let passkey = Passkey::new(4);
    let mut signers = soroban_sdk::Vec::new(&w.e);
    signers.push_back(passkey.signer(&w));
    let expiring = account::Op::AddRule(
        account::ContextRuleType::Default,
        w.name("session"),
        Some(w.e.ledger().sequence() + 1000),
        signers,
        soroban_sdk::Map::new(&w.e),
    );
    assert!(w.deploy(&ephemeral, &[expiring]).is_err());
    assert!(w.account(&w.address_of(&ephemeral)).try_version().is_err());
}

#[test]
fn the_constructor_cannot_be_called_again() {
    let w = World::new();
    let wallet = w.create_wallet(1);
    let attacker = Passkey::new(66);
    let ops = soroban_sdk::Vec::from_slice(&w.e, &[w.add_rule("mine", &[&attacker])]);

    let result = w.e.try_invoke_contract::<soroban_sdk::Val, soroban_sdk::Error>(
        &wallet.address,
        &Symbol::new(&w.e, "__constructor"),
        soroban_sdk::vec![&w.e, soroban_sdk::IntoVal::into_val(&ops, &w.e)],
    );

    assert!(result.is_err());
    assert_eq!(w.rules(&wallet.address).len(), 2);
    let _ = (Address::generate(&w.e), flatten::<(), ()>);
}
