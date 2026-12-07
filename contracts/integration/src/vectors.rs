//! The shared test vectors in `spec/vectors`, in both directions.
//!
//! The wallet's TypeScript library wrote `recovery-code.json`,
//! `passkey.json`, `encodings.json` and `messages.json`. Here the contracts
//! are checked against them: what the library signs, the contracts accept.
//!
//! `contracts.json` is the strongest of these: whole transactions the
//! library built and signed, replayed here against the built Wasm.
//! `ml-dsa-passkey.json` does the same for passkeys whose key is ML-DSA.
//!
//! `account-reads.json` goes the other way. It is written from here, out of
//! what the account contract really returns, and the library's decoder and
//! classifier are tested against it. A test fails when the committed file no
//! longer matches; `make vectors` rewrites it.
use ed25519_dalek::{Signature as Ed25519Signature, Verifier as _, VerifyingKey};
use serde_json::{json, Value};
use soroban_sdk::{
    testutils::Ledger as _,
    xdr::{Limits, ReadXdr, ScVal, SorobanAuthorizationEntry, SorobanCredentials, ToXdr},
    Address, Bytes, BytesN, Env, Error, Map, Symbol, TryFromVal, Val, Vec,
};

use crate::{
    keys::{sha256, MlDsaKey, Passkey, SignerKey, ML_DSA_CONTEXT},
    world::{
        account, contract_address, mldsa, webauthn, webauthn_mldsa, World, FIXED_LEDGER,
        FIXED_NETWORK,
    },
};

const VECTORS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../spec/vectors");

fn load(name: &str) -> Value {
    let text = std::fs::read_to_string(format!("{VECTORS}/{name}"))
        .unwrap_or_else(|error| panic!("cannot read spec/vectors/{name}: {error}"));
    serde_json::from_str(&text).unwrap()
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_else(|| panic!("expected a string, found {value}"))
}

fn unhex(value: &Value) -> std::vec::Vec<u8> {
    hex::decode(text(value)).unwrap()
}

fn unhex32(value: &Value) -> [u8; 32] {
    unhex(value).try_into().unwrap()
}

fn bytes(e: &Env, data: &[u8]) -> Bytes {
    Bytes::from_slice(e, data)
}

fn address(e: &Env, value: &Value) -> Address {
    Address::from_str(e, text(value))
}

fn strkey(address: &Address) -> std::string::String {
    let text = address.to_string();
    let mut buffer = vec![0u8; text.len() as usize];
    text.copy_into_slice(&mut buffer);
    std::string::String::from_utf8(buffer).unwrap()
}

fn std_string(text: &soroban_sdk::String) -> std::string::String {
    let mut buffer = vec![0u8; text.len() as usize];
    text.copy_into_slice(&mut buffer);
    std::string::String::from_utf8(buffer).unwrap()
}

fn to_hex(data: &Bytes) -> std::string::String {
    hex::encode(data.iter().collect::<std::vec::Vec<u8>>())
}

// ################## FROM THE LIBRARY TO THE CONTRACTS ##################

#[test]
fn an_ml_dsa_signature_made_by_the_library_verifies() {
    let w = World::new();
    let case = &load("recovery-code.json")["cases"][0];
    let vector = &load("messages.json")["ml_dsa_signature"];
    let public_key = unhex(&case["recovery_signing_key"]["public_key_hex"]);
    let key_data = unhex(&case["recovery_key_data"]["key_data_hex"]);
    let message = unhex(&vector["message_hex"]);
    let signature = unhex(&vector["signature_hex"]);
    assert_eq!(text(&vector["context"]).as_bytes(), ML_DSA_CONTEXT);
    assert_eq!(hex::encode(sha256(&public_key)), text(&vector["public_key_sha256_hex"]));

    let mut sig_data = public_key.clone();
    sig_data.extend_from_slice(&signature);
    let verifier = mldsa::Client::new(&w.e, &w.mldsa);
    assert!(verifier.verify(
        &bytes(&w.e, &message),
        &bytes(&w.e, &key_data),
        &bytes(&w.e, &sig_data)
    ));

    // A second implementation, from the same seed: the same public key and,
    // signing deterministically, the same signature.
    let key = MlDsaKey::from_seed(unhex32(&case["recovery_signing_key"]["seed_hex"]), vec![]);
    assert_eq!(key.public_key(), public_key);
    assert_eq!(key.sign_raw(&message, ML_DSA_CONTEXT), signature);
}

#[test]
fn derived_ml_dsa_keys_match_a_second_implementation() {
    let w = World::new();
    let verifier = mldsa::Client::new(&w.e, &w.mldsa);
    let mut checked = 0;

    for case in load("recovery-code.json")["cases"].as_array().unwrap() {
        let key = &case["recovery_signing_key"];
        let public_key = MlDsaKey::from_seed(unhex32(&key["seed_hex"]), vec![]).public_key();
        assert_eq!(hex::encode(&public_key), text(&key["public_key_hex"]));

        // The key_data the library builds names that key to the verifier.
        let key_data = unhex(&case["recovery_key_data"]["key_data_hex"]);
        assert_eq!(key_data.len(), 32 + 3 + 32 + 32);
        assert_eq!(
            verifier.canonicalize_key(&bytes(&w.e, &key_data)),
            bytes(&w.e, &sha256(&public_key))
        );
        checked += 1;
    }
    for case in load("passkey.json")["cases"].as_array().unwrap() {
        let key = &case["hardening_key"];
        let public_key = MlDsaKey::from_seed(unhex32(&key["seed_hex"]), vec![]).public_key();
        assert_eq!(hex::encode(&public_key), text(&key["public_key_hex"]));

        let key_data = unhex(&key["key_data_hex"]);
        assert_eq!(key_data.len(), 32 + 3);
        assert_eq!(
            verifier.canonicalize_key(&bytes(&w.e, &key_data)),
            bytes(&w.e, &sha256(&public_key))
        );
        checked += 1;
    }
    assert!(checked >= 5);
}

#[test]
fn the_p256_verifier_reads_the_public_key_from_the_librarys_key_data() {
    let w = World::new();
    let verifier = webauthn::Client::new(&w.e, &w.webauthn);
    let cases = load("encodings.json");
    let cases = cases["p256_key_data"]["valid"].as_array().unwrap();
    assert!(!cases.is_empty());

    for case in cases {
        let key_data = unhex(&case["key_data_hex"]);
        let public_key = unhex(&case["public_key_hex"]);
        assert_eq!(public_key.len(), 65);
        assert_eq!(verifier.canonicalize_key(&bytes(&w.e, &key_data)), bytes(&w.e, &public_key));
    }
}

#[test]
fn a_registration_signed_by_the_library_is_accepted() {
    for case in load("messages.json")["recovery_index"].as_array().unwrap() {
        let w = World::fixed();
        assert_eq!(strkey(&w.index), text(&case["index_contract"]));
        let account = address(&w.e, &case["account"]);
        let lookup_key = BytesN::from_array(&w.e, &unhex32(&case["lookup_public_key_hex"]));
        let signature: [u8; 64] = unhex(&case["signature_hex"]).try_into().unwrap();

        // The contract, and this crate's own off-chain code, derive the
        // message the library signed.
        let message = unhex32(&case["message_hex"]);
        assert_eq!(w.index().registration_digest(&account).to_array(), message);
        assert_eq!(w.registration_digest(&account), message);

        w.index().register(&lookup_key, &account, &BytesN::from_array(&w.e, &signature));
        assert_eq!(w.index().get(&lookup_key), Some(account));
    }
}

#[test]
fn a_creation_signed_by_the_library_matches_the_deployer() {
    for case in load("messages.json")["deploy"].as_array().unwrap() {
        let w = World::fixed();
        assert_eq!(strkey(&w.deployer), text(&case["deployer"]));
        let code = BytesN::from_array(&w.e, &unhex32(&case["wasm_hash_hex"]));
        let ephemeral = unhex32(&case["ephemeral_public_key_hex"]);
        let ephemeral_key = BytesN::from_array(&w.e, &ephemeral);

        let mut args: Vec<Val> = Vec::new(&w.e);
        for arg in case["constructor_args"].as_array().unwrap() {
            let value = ScVal::from_xdr(unhex(&arg["xdr_hex"]), Limits::none()).unwrap();
            args.push_back(Val::try_from_val(&w.e, &value).unwrap());
        }
        assert_eq!(to_hex(&args.clone().to_xdr(&w.e)), text(&case["constructor_args_vec_xdr_hex"]));

        // The message.
        let message = unhex32(&case["message_hex"]);
        assert_eq!(
            w.deployer().deployment_digest(&code, &ephemeral_key, &args).to_array(),
            message
        );

        // The signature the deployer would check.
        let signature = Ed25519Signature::from_slice(&unhex(&case["signature_hex"])).unwrap();
        VerifyingKey::from_bytes(&ephemeral).unwrap().verify(&message, &signature).unwrap();

        // The address, on both networks.
        for network in ["testnet", "mainnet"] {
            let expected = &case["account"][network];
            let passphrase = text(&expected["network_passphrase"]);
            w.e.ledger().with_mut(|ledger| ledger.network_id = sha256(passphrase.as_bytes()));
            assert_eq!(
                strkey(&w.deployer().address_of(&ephemeral_key)),
                text(&expected["address"])
            );
        }
    }
}

/// The values of a list of XDR-encoded `ScVal`s.
fn values(e: &Env, list: &Value) -> Vec<Val> {
    let mut out = Vec::new(e);
    for item in list.as_array().unwrap() {
        let value = ScVal::from_xdr(unhex(item), Limits::none()).unwrap();
        out.push_back(Val::try_from_val(e, &value).unwrap());
    }
    out
}

/// The account's rules as the vector files write them, without the
/// library's opinion of what kind each is.
fn rules_on_chain(w: &World, account: &Address) -> Value {
    without_kind(&Value::Array(w.rules(account).iter().map(|rule| rule_json(rule, "")).collect()))
}

fn without_kind(rules: &Value) -> Value {
    let mut rules = rules.clone();
    for rule in rules.as_array_mut().unwrap() {
        rule.as_object_mut().unwrap().remove("kind");
    }
    rules
}

#[test]
fn transactions_built_by_the_library_run_on_the_contracts() {
    let vector = load("contracts.json");
    let w = World::fixed();
    assert_eq!(text(&vector["network_passphrase"]), FIXED_NETWORK);
    assert_eq!(vector["ledger"], FIXED_LEDGER);
    for (name, contract) in [
        ("recovery_index", &w.index),
        ("deployer", &w.deployer),
        ("ml_dsa_verifier", &w.mldsa),
        ("p256_verifier", &w.webauthn),
    ] {
        assert_eq!(strkey(contract), text(&vector["contracts"][name]), "{name}");
    }

    // Creating the wallet. The library predicted the address, and encoded
    // the operations the constructor runs. The ephemeral key signs here,
    // because the signature covers the hash of the account's code, which
    // changes with every build.
    let create = &vector["create"];
    let seed = unhex32(&vector["keys"]["ephemeral"]["seed_hex"]);
    let ephemeral = ed25519_dalek::SigningKey::from_bytes(&seed);
    let account = address(&w.e, &create["account"]);
    assert_eq!(w.address_of(&ephemeral), account);

    let args = ScVal::from_xdr(unhex(&create["constructor_args_xdr_hex"]), Limits::none()).unwrap();
    let args = Vec::<Val>::try_from_val(&w.e, &Val::try_from_val(&w.e, &args).unwrap()).unwrap();
    assert_eq!(
        hex::encode(sha256(&unhex(&create["constructor_args_xdr_hex"]))),
        text(&create["constructor_args_hash_hex"])
    );
    assert_eq!(w.deploy_args(&ephemeral, &args), Ok(account.clone()));
    let mut rules = rules_on_chain(&w, &account);
    assert_eq!(rules, without_kind(&create["rules_after"]));

    // Every call, in order, with the authorization entry the library signed.
    let calls = vector["calls"].as_array().unwrap();
    assert!(calls.len() >= 13);
    let (mut accepted, mut refused) = (0, 0);
    for call in calls {
        let comment = text(&call["comment"]);
        let contract = address(&w.e, &call["contract"]);
        let entry = SorobanAuthorizationEntry::from_xdr_base64(
            text(&call["auth_entry_xdr_base64"]),
            Limits::none(),
        )
        .unwrap();

        // What the library says it signed is what this crate derives for
        // the same entry. The payload depends on the credential type, and
        // one refused call signs for one type and submits as the other.
        let (credentials, credential_type) = match &entry.credentials {
            SorobanCredentials::Address(credentials) => (credentials, "address"),
            SorobanCredentials::AddressV2(credentials) => (credentials, "address_v2"),
            other => panic!("{comment}: unexpected credentials {other:?}"),
        };
        assert_eq!(credential_type, text(&call["credential_type"]), "{comment}");
        assert_eq!(credentials.nonce, call["nonce"].as_i64().unwrap(), "{comment}");
        let signed_nonce = call["signed_nonce"].as_i64().unwrap();
        let expiration = credentials.signature_expiration_ledger;
        let payload = match text(&call["signed_credential_type"]) {
            "address" => w.payload(signed_nonce, expiration, &entry.root_invocation),
            "address_v2" => {
                w.payload_v2(&account, signed_nonce, expiration, &entry.root_invocation)
            }
            other => panic!("{comment}: unknown credential type {other}"),
        };
        assert_eq!(hex::encode(payload), text(&call["signature_payload_hex"]), "{comment}");
        let rule_ids: std::vec::Vec<u32> = call["context_rule_ids"]
            .as_array()
            .unwrap()
            .iter()
            .map(|id| id.as_u64().unwrap() as u32)
            .collect();
        assert_eq!(
            hex::encode(w.auth_digest(&account, &payload, &rule_ids)),
            text(&call["auth_digest_hex"]),
            "{comment}"
        );

        w.e.set_auths(&[entry]);
        let result = w.e.try_invoke_contract::<Val, Error>(
            &contract,
            &Symbol::new(&w.e, text(&call["function"])),
            values(&w.e, &call["args_xdr_hex"]),
        );

        match text(&call["expect"]) {
            "ok" => {
                let value = match result {
                    Ok(Ok(value)) => value,
                    other => panic!("{comment}: expected success, got {other:?}"),
                };
                assert_eq!(to_hex(&value.to_xdr(&w.e)), text(&call["result_xdr_hex"]), "{comment}");
                rules = rules_on_chain(&w, &account);
                assert_eq!(rules, without_kind(&call["rules_after"]), "{comment}");
                accepted += 1;
            }
            "refused" => {
                assert!(result.is_err(), "{comment}: expected a refusal");
                assert_eq!(rules_on_chain(&w, &account), rules, "{comment}");
                refused += 1;
            }
            other => panic!("{comment}: unknown expectation {other}"),
        }
    }
    assert!(accepted >= 9 && refused >= 4);

    // Both recovery codes lead to the account: the first was registered by
    // the constructor, the second by the batch that replaced it.
    for code in vector["keys"]["recovery_codes"].as_array().unwrap() {
        let lookup = BytesN::from_array(&w.e, &unhex32(&code["lookup_public_key_hex"]));
        assert_eq!(w.index().get(&lookup), Some(account.clone()));
    }
}

/// The library's ML-DSA passkey `key_data`: what it calls valid, the
/// verifier takes; what it calls invalid, the verifier refuses.
#[test]
fn ml_dsa_passkey_key_data_from_the_library_is_read_as_the_library_reads_it() {
    let vector = load("ml-dsa-passkey.json");
    let w = World::fixed();
    let verifier = webauthn_mldsa::Client::new(&w.e, &w.webauthn_mldsa);
    let key_data = &vector["key_data"];

    for case in key_data["valid"].as_array().unwrap() {
        let data = bytes(&w.e, &unhex(&case["key_data_hex"]));
        assert_eq!(
            to_hex(&verifier.canonicalize_key(&data)),
            text(&case["public_key_sha256_hex"]),
            "{}",
            text(&case["param"])
        );
    }
    let invalid = key_data["invalid"].as_array().unwrap();
    assert!(invalid.len() >= 5);
    for case in invalid {
        let data = bytes(&w.e, &unhex(&case["key_data_hex"]));
        assert!(verifier.try_canonicalize_key(&data).is_err(), "{}", text(&case["comment"]));
    }
}

/// One `sig_data` the library encoded, checked by the verifier on its own.
#[test]
fn an_ml_dsa_passkey_sig_data_from_the_library_verifies() {
    let vector = load("ml-dsa-passkey.json");
    let w = World::fixed();
    let verifier = webauthn_mldsa::Client::new(&w.e, &w.webauthn_mldsa);
    let case = &vector["sig_data"];
    let passkey_key_data = bytes(&w.e, &unhex(&vector["key_data"]["valid"][2]["key_data_hex"]));
    let digest = bytes(&w.e, &unhex(&case["digest_hex"]));
    let sig_data = bytes(&w.e, &unhex(&case["sig_data_xdr_hex"]));

    assert!(verifier.verify(&digest, &passkey_key_data, &sig_data));

    // Another digest: refused.
    let mut other = unhex(&case["digest_hex"]);
    other[0] ^= 1;
    assert!(verifier.try_verify(&bytes(&w.e, &other), &passkey_key_data, &sig_data).is_err());
}

/// Whole transactions the library built and signed with an ML-DSA passkey:
/// a wallet created with one, then a batch it signs that registers a second
/// passkey's key and adds its rule.
#[test]
fn ml_dsa_passkey_transactions_built_by_the_library_run_on_the_contracts() {
    let vector = load("ml-dsa-passkey.json");
    let w = World::fixed();
    assert_eq!(text(&vector["network_passphrase"]), FIXED_NETWORK);
    assert_eq!(vector["ledger"], FIXED_LEDGER);
    for (name, contract) in [
        ("recovery_index", &w.index),
        ("deployer", &w.deployer),
        ("ml_dsa_verifier", &w.mldsa),
        ("p256_verifier", &w.webauthn),
        ("ml_dsa_passkey_verifier", &w.webauthn_mldsa),
        ("key_registry", &w.key_registry),
    ] {
        assert_eq!(strkey(contract), text(&vector["contracts"][name]), "{name}");
    }

    let registry_matches = |list: &Value, comment: &str| {
        for entry in list.as_array().unwrap() {
            let hash = BytesN::from_array(&w.e, &unhex32(&entry["hash_hex"]));
            let key = bytes(&w.e, &unhex(&entry["public_key_hex"]));
            assert_eq!(w.key_registry().get(&hash), Some(key), "{comment}");
        }
    };

    let create = &vector["create"];
    let seed = unhex32(&vector["keys"]["ephemeral"]["seed_hex"]);
    let ephemeral = ed25519_dalek::SigningKey::from_bytes(&seed);
    let account = address(&w.e, &create["account"]);
    assert_eq!(w.address_of(&ephemeral), account);
    let args = ScVal::from_xdr(unhex(&create["constructor_args_xdr_hex"]), Limits::none()).unwrap();
    let args = Vec::<Val>::try_from_val(&w.e, &Val::try_from_val(&w.e, &args).unwrap()).unwrap();
    assert_eq!(w.deploy_args(&ephemeral, &args), Ok(account.clone()));
    assert_eq!(rules_on_chain(&w, &account), without_kind(&create["rules_after"]));
    registry_matches(&create["registry_after"], "creation");

    let calls = vector["calls"].as_array().unwrap();
    assert!(!calls.is_empty());
    for call in calls {
        let comment = text(&call["comment"]);
        let contract = address(&w.e, &call["contract"]);
        let entry = SorobanAuthorizationEntry::from_xdr_base64(
            text(&call["auth_entry_xdr_base64"]),
            Limits::none(),
        )
        .unwrap();
        let credentials = match &entry.credentials {
            SorobanCredentials::Address(credentials) => credentials,
            other => panic!("{comment}: unexpected credentials {other:?}"),
        };
        assert_eq!(text(&call["credential_type"]), "address", "{comment}");
        assert_eq!(credentials.nonce, call["nonce"].as_i64().unwrap(), "{comment}");
        let payload = w.payload(
            credentials.nonce,
            credentials.signature_expiration_ledger,
            &entry.root_invocation,
        );
        assert_eq!(hex::encode(payload), text(&call["signature_payload_hex"]), "{comment}");
        let rule_ids: std::vec::Vec<u32> = call["context_rule_ids"]
            .as_array()
            .unwrap()
            .iter()
            .map(|id| id.as_u64().unwrap() as u32)
            .collect();
        let digest = w.auth_digest(&account, &payload, &rule_ids);
        assert_eq!(hex::encode(digest), text(&call["auth_digest_hex"]), "{comment}");

        w.e.set_auths(&[entry]);
        let result = w.e.try_invoke_contract::<Val, Error>(
            &contract,
            &Symbol::new(&w.e, text(&call["function"])),
            values(&w.e, &call["args_xdr_hex"]),
        );
        assert_eq!(text(&call["expect"]), "ok", "{comment}");
        let value = match result {
            Ok(Ok(value)) => value,
            other => panic!("{comment}: expected success, got {other:?}"),
        };
        assert_eq!(to_hex(&value.to_xdr(&w.e)), text(&call["result_xdr_hex"]), "{comment}");
        assert_eq!(rules_on_chain(&w, &account), without_kind(&call["rules_after"]), "{comment}");
        registry_matches(&call["registry_after"], comment);
    }
}

// ################## FROM THE CONTRACTS TO THE LIBRARY ##################

fn context_type_json(context_type: &account::ContextRuleType) -> Value {
    match context_type {
        account::ContextRuleType::Default => json!("Default"),
        account::ContextRuleType::CallContract(contract) => {
            json!({ "CallContract": strkey(contract) })
        }
        account::ContextRuleType::CreateContract(hash) => {
            json!({ "CreateContract": hex::encode(hash.to_array()) })
        }
        account::ContextRuleType::CreateContractExternalRef(owner, tag) => {
            json!({ "CreateContractExternalRef": [strkey(owner), std_string(tag)] })
        }
    }
}

fn rule_json(rule: &account::ContextRule, kind: &str) -> Value {
    let signers: std::vec::Vec<Value> = rule
        .signers
        .iter()
        .map(|signer| match signer {
            account::Signer::External(verifier, key_data) => {
                json!({ "verifier": strkey(&verifier), "key_data_hex": to_hex(&key_data) })
            }
            account::Signer::Delegated(address) => json!({ "delegated": strkey(&address) }),
        })
        .collect();
    json!({
        "id": rule.id,
        "name": std_string(&rule.name),
        "kind": kind,
        "context_type": context_type_json(&rule.context_type),
        "valid_until": rule.valid_until,
        "signers": signers,
        "signer_ids": rule.signer_ids.iter().collect::<std::vec::Vec<u32>>(),
        "policies": rule.policies.iter().map(|policy| strkey(&policy)).collect::<std::vec::Vec<_>>(),
        "policy_ids": rule.policy_ids.iter().collect::<std::vec::Vec<u32>>(),
    })
}

/// One case: the pages the account returns for `(start_id, limit)` requests,
/// and its rules with the kind the wallet should see in each.
fn case_json(
    w: &World,
    comment: &str,
    account: &Address,
    requests: &[(u32, u32)],
    kinds: &[(u32, &str)],
) -> Value {
    let client = w.account(account);
    let pages: std::vec::Vec<Value> = requests
        .iter()
        .map(|(start_id, limit)| {
            let page = client.get_context_rules(start_id, limit);
            json!({
                "start_id": start_id,
                "limit": limit,
                "rule_ids": page.rules.iter().map(|rule| rule.id).collect::<std::vec::Vec<u32>>(),
                "next_id": page.next_id,
                "end_id": page.end_id,
                "rule_page_xdr_hex": to_hex(&page.to_xdr(&w.e)),
            })
        })
        .collect();

    let rules = w.rules(account);
    assert_eq!(
        rules.iter().map(|rule| rule.id).collect::<std::vec::Vec<u32>>(),
        kinds.iter().map(|(id, _)| *id).collect::<std::vec::Vec<u32>>(),
        "{comment}"
    );
    let rules: std::vec::Vec<Value> =
        rules.iter().zip(kinds).map(|(rule, (_, kind))| rule_json(rule, kind)).collect();

    json!({ "comment": comment, "account": strkey(account), "pages": pages, "rules": rules })
}

fn account_reads() -> Value {
    let w = World::fixed();
    let mut cases = std::vec::Vec::new();

    // A wallet, then the same wallet as it changes.
    let wallet = w.create_wallet(7);
    cases.push(case_json(
        &w,
        "A new wallet: a passkey and a recovery code.",
        &wallet.address,
        &[(0, 32)],
        &[(0, "p256"), (1, "recovery")],
    ));

    let hardening = MlDsaKey::hardening(71);
    w.batch(
        &wallet.address,
        &[w.add_rule("manatee#01", &[&wallet.passkey, &hardening])],
        0,
        &[&wallet.passkey],
    )
    .unwrap();
    cases.push(case_json(
        &w,
        "Post-quantum protection half switched on: the plain rule and the two-signer rule of one passkey exist together.",
        &wallet.address,
        &[(0, 32)],
        &[(0, "p256"), (1, "recovery"), (2, "p256-hardened")],
    ));

    let second_recovery = MlDsaKey::recovery(72);
    let second_passkey = Passkey::new(73);
    w.batch(
        &wallet.address,
        &[
            account::Op::RemoveRule(0),
            w.add_rule("recovery", &[&second_recovery]),
            account::Op::RemoveRule(1),
            w.add_rule("manatee#02", &[&second_passkey]),
        ],
        2,
        &[&wallet.passkey, &hardening],
    )
    .unwrap();
    cases.push(case_json(
        &w,
        "Later: protection on, recovery code replaced, a second passkey. Ids 0 and 1 are gone, so pages can be empty.",
        &wallet.address,
        &[(0, 2), (2, 2), (4, 2), (0, 1), (3, 100), (5, 10), (0, 0)],
        &[(2, "p256-hardened"), (3, "recovery"), (4, "p256")],
    ));

    // Rules the wallet did not create. Each must be shown as custom.
    let other = w.create_wallet(8);
    let passkey = |seed: u8| Passkey::new(seed);
    let signers = |keys: &[&dyn SignerKey]| {
        let mut out = Vec::new(&w.e);
        for key in keys {
            out.push_back(key.signer(&w));
        }
        out
    };
    let no_policies = || Map::<Address, Val>::new(&w.e);
    let external = |verifier: &Address, key_data: &[u8]| {
        let mut out = Vec::new(&w.e);
        out.push_back(account::Signer::External(verifier.clone(), bytes(&w.e, key_data)));
        out
    };
    let default_rule = |name: &str, signers: Vec<account::Signer>| {
        account::Op::AddRule(
            account::ContextRuleType::Default,
            w.name(name),
            None,
            signers,
            no_policies(),
        )
    };
    let unknown_verifier = w.e.register_at(&contract_address(&w.e, 0x66), mldsa::WASM, ());
    let delegate = contract_address(&w.e, 0x77);

    let (r1, r2, r3) = (MlDsaKey::recovery(81), MlDsaKey::recovery(82), MlDsaKey::recovery(83));
    let batches: [std::vec::Vec<account::Op>; 4] = [
        std::vec![
            // 2: three recovery keys behind a threshold policy.
            w.add_rule_with_threshold("recovery", &[&r1, &r2, &r3], Some(2)),
            // 3: a passkey rule that expires.
            account::Op::AddRule(
                account::ContextRuleType::Default,
                w.name("session"),
                Some(5_000_000),
                signers(&[&passkey(84)]),
                no_policies(),
            ),
            // 4: a passkey rule limited to one contract.
            account::Op::AddRule(
                account::ContextRuleType::CallContract(w.token.clone()),
                w.name("token only"),
                None,
                signers(&[&passkey(85)]),
                no_policies(),
            ),
        ],
        std::vec![
            // 5: a P-256 key without fee key and credential id.
            default_rule("bare key", external(&w.webauthn, &passkey(86).public_key())),
            // 6: two passkeys in one rule.
            default_rule("two passkeys", signers(&[&passkey(87), &passkey(88)])),
            // 7: a hardening key on its own.
            default_rule("lone hardening", signers(&[&MlDsaKey::hardening(89)])),
            // 8: a recovery key on a verifier the wallet does not know.
            default_rule(
                "other verifier",
                external(&unknown_verifier, &MlDsaKey::recovery(90).key_data())
            ),
        ],
        std::vec![
            // 9: a passkey with a policy.
            w.add_rule_with_threshold("with policy", &[&passkey(91)], Some(1)),
            // 10: a delegated signer.
            default_rule("delegated", {
                let mut out = Vec::new(&w.e);
                out.push_back(account::Signer::Delegated(delegate.clone()));
                out
            }),
            // 11: a passkey with a recovery key where its hardening key belongs.
            default_rule("wrong role", signers(&[&passkey(92), &MlDsaKey::recovery(93)])),
        ],
        std::vec![
            // 12: a recovery key whose key_data has another layout version.
            default_rule("future layout", {
                let mut key_data = MlDsaKey::recovery(94).key_data();
                key_data[32] = 0x02;
                external(&w.mldsa, &key_data)
            }),
            // 13: a recovery key whose key_data stops after the three bytes.
            default_rule("short recovery", {
                let key_data = MlDsaKey::recovery(95).key_data();
                external(&w.mldsa, &key_data[..35])
            }),
            // 14: a passkey whose credential id is missing.
            default_rule("no credential", {
                let key_data = passkey(96).key_data();
                external(&w.webauthn, &key_data[..97])
            }),
        ],
    ];
    for ops in &batches {
        w.batch(&other.address, ops, 0, &[&other.passkey]).unwrap();
    }
    let mut kinds = std::vec![(0u32, "p256"), (1, "recovery")];
    kinds.extend((2..=14).map(|id| (id, "custom")));
    cases.push(case_json(
        &w,
        "A wallet with thirteen rules it did not create, each of a shape the wallet must show as custom.",
        &other.address,
        &[(0, 32), (0, 8), (8, 8)],
        &kinds,
    ));

    json!({
        "format": "manatee-wallet-test-vectors",
        "format_version": 1,
        "spec": "spec/formats.md, draft v1, section 9",
        "generator": "contracts/integration/src/vectors.rs (make vectors)",
        "description": "What the account contract returns from get_context_rules, taken from the built contract, and how the wallet should classify each rule. rule_page_xdr_hex is the XDR of the returned ScVal.",
        "network_passphrase": FIXED_NETWORK,
        "contracts": {
            "recovery_index": strkey(&w.index),
            "deployer": strkey(&w.deployer),
            "ml_dsa_verifier": strkey(&w.mldsa),
            "p256_verifier": strkey(&w.webauthn),
            "threshold_policy": strkey(&w.policy),
        },
        "cases": cases,
    })
}

#[test]
fn account_reads_file_is_current() {
    let expected = serde_json::to_string_pretty(&account_reads()).unwrap() + "\n";
    let path = format!("{VECTORS}/account-reads.json");

    if std::env::var_os("MANATEE_WRITE_VECTORS").is_some() {
        std::fs::write(&path, &expected).unwrap();
    }

    let committed = std::fs::read_to_string(&path).unwrap_or_default();
    assert!(
        committed == expected,
        "spec/vectors/account-reads.json does not match the contract: run `make vectors`"
    );
}
