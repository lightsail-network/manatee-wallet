//! NIST's own signature verification vectors, run through the host functions
//! the ML-DSA verifier is built on.
//!
//! The verifier contract cannot run them itself: it fixes the context
//! string, and these vectors use many. So a small contract here passes each
//! vector's context straight to the host. This checks that what the network
//! calls ML-DSA is the standard's ML-DSA, for valid signatures and for each
//! way NIST damages one.
use serde_json::Value;
use soroban_sdk::{contract, contractimpl, Bytes, BytesN, Env};

#[contract]
struct RawMlDsa;

#[contractimpl]
impl RawMlDsa {
    pub fn verify_44(e: Env, pk: BytesN<1312>, message: Bytes, sig: BytesN<2420>, ctx: Bytes) {
        e.crypto().ml_dsa_44_verify(&pk, &message, &sig, &ctx);
    }

    pub fn verify_65(e: Env, pk: BytesN<1952>, message: Bytes, sig: BytesN<3309>, ctx: Bytes) {
        e.crypto().ml_dsa_65_verify(&pk, &message, &sig, &ctx);
    }

    pub fn verify_87(e: Env, pk: BytesN<2592>, message: Bytes, sig: BytesN<4627>, ctx: Bytes) {
        e.crypto().ml_dsa_87_verify(&pk, &message, &sig, &ctx);
    }
}

fn field(test: &Value, name: &str) -> std::vec::Vec<u8> {
    hex::decode(test[name].as_str().unwrap()).unwrap()
}

fn sized<const N: usize>(e: &Env, data: &[u8]) -> Option<BytesN<N>> {
    let array: [u8; N] = data.try_into().ok()?;
    Some(BytesN::from_array(e, &array))
}

#[test]
fn the_hosts_ml_dsa_agrees_with_nist() {
    let text = include_str!("../fixtures/acvp_ml_dsa_sigver.json");
    let vectors: Value = serde_json::from_str(text).unwrap();
    let e = Env::default();
    let client = RawMlDsaClient::new(&e, &e.register(RawMlDsa, ()));
    let (mut accepted, mut rejected) = (0, 0);

    for group in vectors["groups"].as_array().unwrap() {
        let set = group["parameterSet"].as_str().unwrap();
        for test in group["tests"].as_array().unwrap() {
            let (pk, signature) = (field(test, "pk"), field(test, "signature"));
            let message = Bytes::from_slice(&e, &field(test, "message"));
            let context = Bytes::from_slice(&e, &field(test, "context"));

            // A key or signature of the wrong length never reaches the host.
            let verified = match set {
                "ML-DSA-44" => match (sized(&e, &pk), sized(&e, &signature)) {
                    (Some(pk), Some(sig)) => {
                        client.try_verify_44(&pk, &message, &sig, &context).is_ok()
                    }
                    _ => false,
                },
                "ML-DSA-65" => match (sized(&e, &pk), sized(&e, &signature)) {
                    (Some(pk), Some(sig)) => {
                        client.try_verify_65(&pk, &message, &sig, &context).is_ok()
                    }
                    _ => false,
                },
                "ML-DSA-87" => match (sized(&e, &pk), sized(&e, &signature)) {
                    (Some(pk), Some(sig)) => {
                        client.try_verify_87(&pk, &message, &sig, &context).is_ok()
                    }
                    _ => false,
                },
                other => panic!("unknown parameter set {other}"),
            };

            let expected = test["testPassed"].as_bool().unwrap();
            assert_eq!(verified, expected, "{set} tcId {}: {}", test["tcId"], test["reason"]);
            if expected {
                accepted += 1;
            } else {
                rejected += 1;
            }
        }
    }

    // Three parameter sets, each with valid signatures and four kinds of
    // damage.
    assert_eq!((accepted, rejected), (9, 36));
}
