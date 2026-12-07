extern crate std;

use ml_dsa::{MlDsa44, MlDsa65, MlDsa87, MlDsaParams, SigningKey};
use soroban_sdk::{vec, Bytes, Env, Error};
use std::vec::Vec as StdVec;

use crate::{MlDsaVerifier, MlDsaVerifierClient, MlDsaVerifierError, CONTEXT};

/// A key pair and a signature over `message`, made with `context`.
struct Signed {
    public_key: StdVec<u8>,
    signature: StdVec<u8>,
}

fn sign<P: MlDsaParams>(seed: u8, message: &[u8], context: &[u8]) -> Signed {
    let key = SigningKey::<P>::from_seed(&[seed; 32].into());
    let expanded = key.expanded_key();
    let signature = expanded.sign_deterministic(message, context).unwrap();
    Signed {
        public_key: expanded.verifying_key().encode().as_slice().to_vec(),
        signature: signature.encode().as_slice().to_vec(),
    }
}

fn setup() -> (Env, MlDsaVerifierClient<'static>) {
    let e = Env::default();
    let id = e.register(MlDsaVerifier, ());
    let client = MlDsaVerifierClient::new(&e, &id);
    (e, client)
}

fn key_data(e: &Env, public_key: &[u8], suffix: &[u8]) -> Bytes {
    let mut out: Bytes = e.crypto().sha256(&Bytes::from_slice(e, public_key)).to_bytes().into();
    out.extend_from_slice(suffix);
    out
}

fn sig_data(e: &Env, public_key: &[u8], signature: &[u8]) -> Bytes {
    let mut out = Bytes::from_slice(e, public_key);
    out.extend_from_slice(signature);
    out
}

fn contract_error(error: MlDsaVerifierError) -> Error {
    Error::from_contract_error(error as u32)
}

const MESSAGE: [u8; 32] = [7u8; 32];

fn check_valid<P: MlDsaParams>(pk_len: usize, sig_len: usize) {
    let (e, client) = setup();
    let s = sign::<P>(1, &MESSAGE, CONTEXT);
    assert_eq!(s.public_key.len(), pk_len);
    assert_eq!(s.signature.len(), sig_len);

    let ok = client.verify(
        &Bytes::from_slice(&e, &MESSAGE),
        &key_data(&e, &s.public_key, &[]),
        &sig_data(&e, &s.public_key, &s.signature),
    );
    assert!(ok);
}

#[test]
fn verifies_ml_dsa_44() {
    check_valid::<MlDsa44>(1312, 2420);
}

#[test]
fn verifies_ml_dsa_65() {
    check_valid::<MlDsa65>(1952, 3309);
}

#[test]
fn verifies_ml_dsa_87() {
    check_valid::<MlDsa87>(2592, 4627);
}

#[test]
fn ignores_bytes_after_the_key_hash() {
    let (e, client) = setup();
    let s = sign::<MlDsa87>(1, &MESSAGE, CONTEXT);
    // Version, parameter set, role, then two 32-byte values: the layout the
    // wallet uses for a recovery code.
    let mut suffix = std::vec![0x01, 0x57, 0x01];
    suffix.extend_from_slice(&[0xAA; 64]);

    assert!(client.verify(
        &Bytes::from_slice(&e, &MESSAGE),
        &key_data(&e, &s.public_key, &suffix),
        &sig_data(&e, &s.public_key, &s.signature),
    ));
}

#[test]
fn verifies_messages_of_other_lengths() {
    let (e, client) = setup();
    for message in [&b""[..], &b"a"[..], &[9u8; 100][..]] {
        let s = sign::<MlDsa65>(2, message, CONTEXT);
        assert!(client.verify(
            &Bytes::from_slice(&e, message),
            &key_data(&e, &s.public_key, &[]),
            &sig_data(&e, &s.public_key, &s.signature),
        ));
    }
}

#[test]
fn rejects_another_context() {
    let (e, client) = setup();
    for context in [&b""[..], &b"manatee-wallet/v2"[..], &b"manatee-wallet/v"[..]] {
        let s = sign::<MlDsa87>(1, &MESSAGE, context);
        let result = client.try_verify(
            &Bytes::from_slice(&e, &MESSAGE),
            &key_data(&e, &s.public_key, &[]),
            &sig_data(&e, &s.public_key, &s.signature),
        );
        assert!(result.is_err());
    }
}

#[test]
fn rejects_another_message() {
    let (e, client) = setup();
    let s = sign::<MlDsa87>(1, &MESSAGE, CONTEXT);
    let mut other = MESSAGE;
    other[0] ^= 1;

    let result = client.try_verify(
        &Bytes::from_slice(&e, &other),
        &key_data(&e, &s.public_key, &[]),
        &sig_data(&e, &s.public_key, &s.signature),
    );
    assert!(result.is_err());
}

#[test]
fn rejects_a_changed_signature() {
    let (e, client) = setup();
    let s = sign::<MlDsa87>(1, &MESSAGE, CONTEXT);

    // Flip one bit at the start, in the middle and at the end.
    for index in [0, s.signature.len() / 2, s.signature.len() - 1] {
        let mut signature = s.signature.clone();
        signature[index] ^= 1;
        let result = client.try_verify(
            &Bytes::from_slice(&e, &MESSAGE),
            &key_data(&e, &s.public_key, &[]),
            &sig_data(&e, &s.public_key, &signature),
        );
        assert!(result.is_err(), "bit flip at {index} was accepted");
    }
}

#[test]
fn rejects_a_signature_by_another_key() {
    let (e, client) = setup();
    let signer = sign::<MlDsa87>(1, &MESSAGE, CONTEXT);
    let other = sign::<MlDsa87>(2, &MESSAGE, CONTEXT);

    // The right public key next to somebody else's signature.
    let result = client.try_verify(
        &Bytes::from_slice(&e, &MESSAGE),
        &key_data(&e, &signer.public_key, &[]),
        &sig_data(&e, &signer.public_key, &other.signature),
    );
    assert!(result.is_err());
}

#[test]
fn rejects_a_public_key_that_does_not_match_key_data() {
    let (e, client) = setup();
    let registered = sign::<MlDsa87>(1, &MESSAGE, CONTEXT);
    let attacker = sign::<MlDsa87>(2, &MESSAGE, CONTEXT);

    // A valid signature by the attacker's own key, presented for the
    // registered key.
    let result = client.try_verify(
        &Bytes::from_slice(&e, &MESSAGE),
        &key_data(&e, &registered.public_key, &[]),
        &sig_data(&e, &attacker.public_key, &attacker.signature),
    );
    assert_eq!(result, Err(Ok(contract_error(MlDsaVerifierError::PublicKeyMismatch))));
}

#[test]
fn rejects_sig_data_of_the_wrong_length() {
    let (e, client) = setup();
    let s = sign::<MlDsa87>(1, &MESSAGE, CONTEXT);
    let good = sig_data(&e, &s.public_key, &s.signature);
    let key = key_data(&e, &s.public_key, &[]);
    let message = Bytes::from_slice(&e, &MESSAGE);

    let mut longer = good.clone();
    longer.push_back(0);
    let shorter = good.slice(0..good.len() - 1);
    let only_key = Bytes::from_slice(&e, &s.public_key);
    let only_signature = Bytes::from_slice(&e, &s.signature);
    let empty = Bytes::new(&e);

    for bad in [longer, shorter, only_key, only_signature, empty] {
        let result = client.try_verify(&message, &key, &bad);
        assert_eq!(result, Err(Ok(contract_error(MlDsaVerifierError::SigDataInvalid))));
    }
}

#[test]
fn rejects_parts_from_different_parameter_sets() {
    let (e, client) = setup();
    let small = sign::<MlDsa44>(1, &MESSAGE, CONTEXT);
    let large = sign::<MlDsa87>(1, &MESSAGE, CONTEXT);

    let result = client.try_verify(
        &Bytes::from_slice(&e, &MESSAGE),
        &key_data(&e, &small.public_key, &[]),
        &sig_data(&e, &small.public_key, &large.signature),
    );
    assert_eq!(result, Err(Ok(contract_error(MlDsaVerifierError::SigDataInvalid))));
}

#[test]
fn no_mix_of_lengths_looks_like_a_parameter_set() {
    let keys = [1312u32, 1952, 2592];
    let signatures = [2420u32, 3309, 4627];
    for (i, key) in keys.iter().enumerate() {
        for (j, signature) in signatures.iter().enumerate() {
            let total = key + signature;
            let is_a_set = keys.iter().zip(signatures.iter()).any(|(k, s)| k + s == total);
            assert_eq!(is_a_set, i == j, "{key} + {signature}");
        }
    }
}

#[test]
fn rejects_short_key_data() {
    let (e, client) = setup();
    let s = sign::<MlDsa87>(1, &MESSAGE, CONTEXT);
    let short = key_data(&e, &s.public_key, &[]).slice(0..31);
    let expected = Err(Ok(contract_error(MlDsaVerifierError::KeyDataInvalid)));

    assert_eq!(
        client.try_verify(
            &Bytes::from_slice(&e, &MESSAGE),
            &short,
            &sig_data(&e, &s.public_key, &s.signature),
        ),
        expected
    );
    assert_eq!(
        client.try_canonicalize_key(&short),
        Err(Ok(contract_error(MlDsaVerifierError::KeyDataInvalid)))
    );
    assert_eq!(
        client.try_batch_canonicalize_key(&vec![&e, short.clone()]),
        Err(Ok(contract_error(MlDsaVerifierError::KeyDataInvalid)))
    );
    assert_eq!(
        client.try_canonicalize_key(&Bytes::new(&e)),
        Err(Ok(contract_error(MlDsaVerifierError::KeyDataInvalid)))
    );
}

#[test]
fn canonical_key_is_the_hash_alone() {
    let (e, client) = setup();
    let s = sign::<MlDsa87>(1, &MESSAGE, CONTEXT);
    let bare = key_data(&e, &s.public_key, &[]);
    let recovery = key_data(&e, &s.public_key, &[0x01, 0x57, 0x01]);
    let hardening = key_data(&e, &s.public_key, &[0x01, 0x57, 0x02]);

    assert_eq!(bare.len(), 32);
    assert_eq!(client.canonicalize_key(&bare), bare);
    // The same key under another suffix is still the same key.
    assert_eq!(client.canonicalize_key(&recovery), bare);
    assert_eq!(client.canonicalize_key(&hardening), bare);
}

#[test]
fn batch_keeps_the_order() {
    let (e, client) = setup();
    let a = key_data(&e, &sign::<MlDsa44>(1, &MESSAGE, CONTEXT).public_key, &[1]);
    let b = key_data(&e, &sign::<MlDsa65>(2, &MESSAGE, CONTEXT).public_key, &[2, 2]);
    let c = key_data(&e, &sign::<MlDsa87>(3, &MESSAGE, CONTEXT).public_key, &[]);

    let out = client.batch_canonicalize_key(&vec![&e, a.clone(), b.clone(), c.clone(), a.clone()]);
    assert_eq!(out, vec![&e, a.slice(0..32), b.slice(0..32), c.slice(0..32), a.slice(0..32)]);
    assert_eq!(client.batch_canonicalize_key(&vec![&e]), vec![&e]);
}
