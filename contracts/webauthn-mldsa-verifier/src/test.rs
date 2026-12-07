extern crate std;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ml_dsa::{MlDsa44, MlDsa65, MlDsa87, MlDsaParams, SigningKey};
use sha2::{Digest, Sha256};
use soroban_sdk::{vec, xdr::ToXdr, Bytes, Env, Error};
use std::{format, string::String as StdString, vec::Vec as StdVec};

use crate::{
    WebAuthnMlDsaError, WebAuthnMlDsaSigData, WebAuthnMlDsaVerifier, WebAuthnMlDsaVerifierClient,
};

const UP: u8 = 0x01;
const UV: u8 = 0x04;
const BE: u8 = 0x08;
const BS: u8 = 0x10;

const HASH: [u8; 32] = [7u8; 32];

fn sha256(data: &[u8]) -> [u8; 32] {
    Sha256::digest(data).into()
}

fn setup() -> (Env, WebAuthnMlDsaVerifierClient<'static>) {
    let e = Env::default();
    let id = e.register(WebAuthnMlDsaVerifier, ());
    let client = WebAuthnMlDsaVerifierClient::new(&e, &id);
    (e, client)
}

fn contract_error(error: WebAuthnMlDsaError) -> Error {
    Error::from_contract_error(error as u32)
}

#[derive(Clone, Copy, PartialEq)]
enum Set {
    L44,
    L65,
    L87,
}

impl Set {
    fn byte(self) -> u8 {
        match self {
            Set::L44 => 0x2C,
            Set::L65 => 0x41,
            Set::L87 => 0x57,
        }
    }
}

fn public_key_of<P: MlDsaParams>(seed: u8) -> StdVec<u8> {
    let key = SigningKey::<P>::from_seed(&[seed; 32].into());
    key.expanded_key().verifying_key().encode().as_slice().to_vec()
}

fn sign_with<P: MlDsaParams>(seed: u8, message: &[u8], context: &[u8]) -> StdVec<u8> {
    let key = SigningKey::<P>::from_seed(&[seed; 32].into());
    key.expanded_key().sign_deterministic(message, context).unwrap().encode().as_slice().to_vec()
}

/// A passkey with an ML-DSA key, as an authenticator holds it.
struct Passkey {
    set: Set,
    seed: u8,
    flags: u8,
    kind: &'static str,
    context: &'static [u8],
}

impl Passkey {
    fn new(set: Set) -> Self {
        Passkey { set, seed: 1, flags: UP | UV | BE | BS, kind: "webauthn.get", context: b"" }
    }

    fn public_key(&self) -> StdVec<u8> {
        match self.set {
            Set::L44 => public_key_of::<MlDsa44>(self.seed),
            Set::L65 => public_key_of::<MlDsa65>(self.seed),
            Set::L87 => public_key_of::<MlDsa87>(self.seed),
        }
    }

    fn sign(&self, message: &[u8]) -> StdVec<u8> {
        match self.set {
            Set::L44 => sign_with::<MlDsa44>(self.seed, message, self.context),
            Set::L65 => sign_with::<MlDsa65>(self.seed, message, self.context),
            Set::L87 => sign_with::<MlDsa87>(self.seed, message, self.context),
        }
    }

    /// `sha256(pk) || 0x01 || set || 0x03 || fee key || credential id`.
    fn key_data(&self) -> StdVec<u8> {
        key_data_for(&self.public_key(), self.set.byte(), &[0xF0; 32], &[0xC1; 20])
    }

    fn authenticator_data(&self) -> StdVec<u8> {
        let mut out = sha256(b"app.manateewallet.com").to_vec();
        out.push(self.flags);
        out.extend_from_slice(&[0, 0, 0, 0]);
        out
    }

    fn client_data(&self, challenge: &[u8]) -> StdVec<u8> {
        format!(
            r#"{{"type":"{}","challenge":"{}","origin":"https://app.manateewallet.com","crossOrigin":false}}"#,
            self.kind,
            URL_SAFE_NO_PAD.encode(challenge)
        )
        .into_bytes()
    }

    /// The parts of an assertion over `hash`, signed as an authenticator
    /// does: over the authenticator data followed by the client data hash.
    fn parts(&self, hash: &[u8]) -> Parts {
        let authenticator_data = self.authenticator_data();
        let client_data = self.client_data(hash);
        let mut message = authenticator_data.clone();
        message.extend_from_slice(&sha256(&client_data));
        Parts {
            authenticator_data,
            client_data,
            public_key: self.public_key(),
            signature: self.sign(&message),
        }
    }
}

fn key_data_for(public_key: &[u8], set: u8, fee_key: &[u8], credential_id: &[u8]) -> StdVec<u8> {
    let mut out = sha256(public_key).to_vec();
    out.extend_from_slice(&[0x01, set, 0x03]);
    out.extend_from_slice(fee_key);
    out.extend_from_slice(credential_id);
    out
}

#[derive(Clone)]
struct Parts {
    authenticator_data: StdVec<u8>,
    client_data: StdVec<u8>,
    public_key: StdVec<u8>,
    signature: StdVec<u8>,
}

impl Parts {
    fn sig_data(&self, e: &Env) -> Bytes {
        WebAuthnMlDsaSigData {
            authenticator_data: Bytes::from_slice(e, &self.authenticator_data),
            client_data: Bytes::from_slice(e, &self.client_data),
            public_key: Bytes::from_slice(e, &self.public_key),
            signature: Bytes::from_slice(e, &self.signature),
        }
        .to_xdr(e)
    }
}

fn verify(
    e: &Env,
    client: &WebAuthnMlDsaVerifierClient,
    hash: &[u8],
    key_data: &[u8],
    parts: &Parts,
) -> Result<bool, Result<Error, soroban_sdk::InvokeError>> {
    match client.try_verify(
        &Bytes::from_slice(e, hash),
        &Bytes::from_slice(e, key_data),
        &parts.sig_data(e),
    ) {
        Ok(Ok(ok)) => Ok(ok),
        Ok(Err(_)) => panic!("unexpected return value"),
        Err(err) => Err(err),
    }
}

fn refused(error: WebAuthnMlDsaError) -> Result<bool, Result<Error, soroban_sdk::InvokeError>> {
    Err(Ok(contract_error(error)))
}

// ################## ACCEPTED ##################

#[test]
fn verifies_each_parameter_set() {
    for (set, key_len, sig_len) in
        [(Set::L44, 1312, 2420), (Set::L65, 1952, 3309), (Set::L87, 2592, 4627)]
    {
        let (e, client) = setup();
        let passkey = Passkey::new(set);
        let parts = passkey.parts(&HASH);
        assert_eq!(parts.public_key.len(), key_len);
        assert_eq!(parts.signature.len(), sig_len);
        assert_eq!(verify(&e, &client, &HASH, &passkey.key_data(), &parts), Ok(true));
    }
}

/// A real ML-DSA-87 passkey: 1Password in Chrome. Its challenge was random,
/// so the verifier gets that challenge, decoded, as the hash.
#[test]
fn verifies_an_assertion_from_1password() {
    let (e, client) = setup();
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../fixtures/1password-ml-dsa-87.json")).unwrap();
    let field = |name: &str| URL_SAFE_NO_PAD.decode(fixture[name].as_str().unwrap()).unwrap();
    let client_data = field("clientDataJSON");
    let json: serde_json::Value = serde_json::from_slice(&client_data).unwrap();
    let hash = URL_SAFE_NO_PAD.decode(json["challenge"].as_str().unwrap()).unwrap();
    let parts = Parts {
        authenticator_data: field("authenticatorData"),
        client_data,
        public_key: field("publicKey"),
        signature: field("signature"),
    };
    let key_data = key_data_for(&parts.public_key, 0x57, &[0; 32], &field("credentialId"));

    assert_eq!(verify(&e, &client, &hash, &key_data, &parts), Ok(true));

    // One bit of the signature changed: refused.
    let mut changed = parts.clone();
    changed.signature[100] ^= 1;
    assert!(verify(&e, &client, &hash, &key_data, &changed).is_err());
}

#[test]
fn ignores_the_fee_key_and_the_credential_id() {
    let (e, client) = setup();
    let passkey = Passkey::new(Set::L87);
    let parts = passkey.parts(&HASH);
    for (fee_key, credential_id) in
        [(&[0u8; 32][..], &[1u8][..]), (&[0xAB; 32][..], &[2u8; 189][..])]
    {
        let key_data = key_data_for(&parts.public_key, 0x57, fee_key, credential_id);
        assert_eq!(verify(&e, &client, &HASH, &key_data, &parts), Ok(true));
    }
}

#[test]
fn accepts_what_openzeppelin_accepts_in_flags_and_client_data() {
    let (e, client) = setup();
    // Not backed up, or backed up: both fine.
    for flags in [UP | UV, UP | UV | BE, UP | UV | BE | BS] {
        let mut passkey = Passkey::new(Set::L44);
        passkey.flags = flags;
        let parts = passkey.parts(&HASH);
        assert_eq!(verify(&e, &client, &HASH, &passkey.key_data(), &parts), Ok(true));
    }
    // Authenticator data longer than 37 bytes (extensions).
    let passkey = Passkey::new(Set::L44);
    let mut parts = passkey.parts(&HASH);
    parts.authenticator_data.extend_from_slice(&[0xA0]);
    let mut message = parts.authenticator_data.clone();
    message.extend_from_slice(&sha256(&parts.client_data));
    parts.signature = passkey.sign(&message);
    assert_eq!(verify(&e, &client, &HASH, &passkey.key_data(), &parts), Ok(true));
}

// ################## KEY DATA ##################

#[test]
fn refuses_key_data_of_another_layout() {
    let (e, client) = setup();
    let passkey = Passkey::new(Set::L87);
    let parts = passkey.parts(&HASH);
    let good = passkey.key_data();

    let mut cases: StdVec<StdVec<u8>> = StdVec::new();
    // Too short: no credential id. Too long: over OpenZeppelin's 256 bytes.
    cases.push(good[..67].to_vec());
    let mut long = good.clone();
    long.resize(257, 0);
    cases.push(long);
    // Another layout version, another role (the wallet's recovery code and
    // hardening keys), an unknown parameter set.
    for (index, value) in [(32, 0x02), (34, 0x01), (34, 0x02), (33, 0x00), (33, 0x58)] {
        let mut bad = good.clone();
        bad[index] = value;
        cases.push(bad);
    }

    for key_data in cases {
        assert_eq!(
            verify(&e, &client, &HASH, &key_data, &parts),
            refused(WebAuthnMlDsaError::KeyDataInvalid)
        );
        assert!(client.try_canonicalize_key(&Bytes::from_slice(&e, &key_data)).is_err());
    }
}

#[test]
fn refuses_a_key_of_another_parameter_set_than_key_data_names() {
    let (e, client) = setup();
    let passkey = Passkey::new(Set::L87);
    let parts = passkey.parts(&HASH);
    // The key is ML-DSA-87; key_data says ML-DSA-44 or 65.
    for set in [0x2C, 0x41] {
        let key_data = key_data_for(&parts.public_key, set, &[0; 32], &[1; 20]);
        assert_eq!(
            verify(&e, &client, &HASH, &key_data, &parts),
            refused(WebAuthnMlDsaError::SigDataInvalid)
        );
    }
}

#[test]
fn refuses_a_public_key_that_does_not_match_key_data() {
    let (e, client) = setup();
    let registered = Passkey::new(Set::L87);
    let mut attacker = Passkey::new(Set::L87);
    attacker.seed = 2;
    // A valid assertion by the attacker's own key, presented for the
    // registered key.
    let parts = attacker.parts(&HASH);
    assert_eq!(
        verify(&e, &client, &HASH, &registered.key_data(), &parts),
        refused(WebAuthnMlDsaError::PublicKeyMismatch)
    );
}

// ################## SIG DATA ##################

#[test]
fn refuses_sig_data_that_is_not_the_structure() {
    let (e, client) = setup();
    let passkey = Passkey::new(Set::L87);
    let parts = passkey.parts(&HASH);
    let call = |sig_data: &Bytes| {
        client.try_verify(
            &Bytes::from_slice(&e, &HASH),
            &Bytes::from_slice(&e, &passkey.key_data()),
            sig_data,
        )
    };

    // Bytes that are not XDR at all: the host refuses to decode them.
    let mut raw = Bytes::from_slice(&e, &parts.public_key);
    raw.extend_from_slice(&parts.signature);
    for sig_data in [Bytes::new(&e), Bytes::from_slice(&e, &[0u8; 64]), raw.clone()] {
        assert!(call(&sig_data).is_err());
    }

    // XDR of something else: the raw verifier's format wrapped as one byte
    // string, or a structure with a field missing.
    let wrapped = raw.to_xdr(&e);
    assert_eq!(call(&wrapped), Err(Ok(contract_error(WebAuthnMlDsaError::SigDataInvalid))));
    let missing = soroban_sdk::map![
        &e,
        (
            soroban_sdk::Symbol::new(&e, "authenticator_data"),
            Bytes::from_slice(&e, &parts.authenticator_data)
        ),
        (soroban_sdk::Symbol::new(&e, "client_data"), Bytes::from_slice(&e, &parts.client_data)),
        (soroban_sdk::Symbol::new(&e, "signature"), Bytes::from_slice(&e, &parts.signature))
    ]
    .to_xdr(&e);
    assert_eq!(call(&missing), Err(Ok(contract_error(WebAuthnMlDsaError::SigDataInvalid))));
}

#[test]
fn refuses_a_key_or_signature_of_the_wrong_length() {
    let (e, client) = setup();
    let passkey = Passkey::new(Set::L65);
    let parts = passkey.parts(&HASH);
    let mut cases = StdVec::new();
    let mut short_signature = parts.clone();
    short_signature.signature.pop();
    cases.push(short_signature);
    let mut long_signature = parts.clone();
    long_signature.signature.push(0);
    cases.push(long_signature);
    let mut short_key = parts.clone();
    short_key.public_key.pop();
    cases.push(short_key);
    for parts in cases {
        assert_eq!(
            verify(&e, &client, &HASH, &passkey.key_data(), &parts),
            refused(WebAuthnMlDsaError::SigDataInvalid)
        );
    }
}

#[test]
fn refuses_a_hash_that_is_not_32_bytes() {
    let (e, client) = setup();
    let passkey = Passkey::new(Set::L44);
    for hash in [&[7u8; 31][..], &[7u8; 33][..], &[][..]] {
        let parts = passkey.parts(hash);
        assert_eq!(
            verify(&e, &client, hash, &passkey.key_data(), &parts),
            refused(WebAuthnMlDsaError::SignaturePayloadInvalid)
        );
    }
}

// ################## WEBAUTHN ##################

#[test]
fn refuses_another_challenge() {
    let (e, client) = setup();
    let passkey = Passkey::new(Set::L44);
    let mut other = HASH;
    other[31] ^= 1;
    let parts = passkey.parts(&other);
    assert_eq!(
        verify(&e, &client, &HASH, &passkey.key_data(), &parts),
        refused(WebAuthnMlDsaError::ChallengeInvalid)
    );
}

#[test]
fn refuses_a_registration_instead_of_an_assertion() {
    let (e, client) = setup();
    let mut passkey = Passkey::new(Set::L44);
    passkey.kind = "webauthn.create";
    let parts = passkey.parts(&HASH);
    assert_eq!(
        verify(&e, &client, &HASH, &passkey.key_data(), &parts),
        refused(WebAuthnMlDsaError::TypeFieldInvalid)
    );
}

#[test]
fn refuses_client_data_that_is_too_long_or_not_json() {
    let (e, client) = setup();
    let passkey = Passkey::new(Set::L44);

    let mut long = passkey.parts(&HASH);
    let mut json = StdString::from_utf8(long.client_data.clone()).unwrap();
    json.insert_str(json.len() - 1, &format!(r#","padding":"{}""#, "x".repeat(1024)));
    long.client_data = json.into_bytes();
    assert_eq!(
        verify(&e, &client, &HASH, &passkey.key_data(), &long),
        refused(WebAuthnMlDsaError::ClientDataTooLong)
    );

    let mut broken = passkey.parts(&HASH);
    broken.client_data = b"{\"type\":\"webauthn.get\"".to_vec();
    assert_eq!(
        verify(&e, &client, &HASH, &passkey.key_data(), &broken),
        refused(WebAuthnMlDsaError::JsonParseError)
    );
}

#[test]
fn refuses_missing_flags_and_short_authenticator_data() {
    let (e, client) = setup();
    for (flags, error) in [
        (UV | BE | BS, WebAuthnMlDsaError::PresentBitNotSet),
        (UP | BE | BS, WebAuthnMlDsaError::VerifiedBitNotSet),
        (UP | UV | BS, WebAuthnMlDsaError::BackupEligibilityAndStateNotSet),
    ] {
        let mut passkey = Passkey::new(Set::L44);
        passkey.flags = flags;
        let parts = passkey.parts(&HASH);
        assert_eq!(verify(&e, &client, &HASH, &passkey.key_data(), &parts), refused(error));
    }

    let passkey = Passkey::new(Set::L44);
    let mut parts = passkey.parts(&HASH);
    parts.authenticator_data.truncate(36);
    assert_eq!(
        verify(&e, &client, &HASH, &passkey.key_data(), &parts),
        refused(WebAuthnMlDsaError::AuthDataFormatInvalid)
    );
}

// ################## SIGNATURE ##################

#[test]
fn refuses_a_signature_over_anything_else() {
    let (e, client) = setup();
    let passkey = Passkey::new(Set::L87);
    let good = passkey.parts(&HASH);

    // Over the hash of the message, as a P-256 authenticator's ECDSA does.
    let mut prehashed = good.clone();
    let mut message = good.authenticator_data.clone();
    message.extend_from_slice(&sha256(&good.client_data));
    prehashed.signature = passkey.sign(&sha256(&message));
    // With the wallet's raw ML-DSA context.
    let mut with_context = Passkey::new(Set::L87);
    with_context.context = b"manatee-wallet/v1";
    let contexted = with_context.parts(&HASH);
    // Authenticator data changed after signing.
    let mut changed = good.clone();
    changed.authenticator_data[33] ^= 1;
    // Another passkey's signature next to this key.
    let mut other = Passkey::new(Set::L87);
    other.seed = 2;
    let mut swapped = good.clone();
    swapped.signature = other.parts(&HASH).signature;

    for parts in [prehashed, contexted, changed, swapped] {
        assert!(verify(&e, &client, &HASH, &passkey.key_data(), &parts).is_err());
    }
}

// ################## CANONICAL KEYS ##################

#[test]
fn the_same_key_with_other_metadata_is_the_same_signer() {
    let (e, client) = setup();
    let public_key = Passkey::new(Set::L87).public_key();
    let first = Bytes::from_slice(&e, &key_data_for(&public_key, 0x57, &[1; 32], &[1; 20]));
    let second = Bytes::from_slice(&e, &key_data_for(&public_key, 0x57, &[2; 32], &[2; 40]));
    let hash = Bytes::from_slice(&e, &sha256(&public_key));

    assert_eq!(client.canonicalize_key(&first), hash);
    assert_eq!(client.canonicalize_key(&second), hash);

    let other = Bytes::from_slice(&e, &Passkey::new(Set::L44).key_data());
    let batch = client.batch_canonicalize_key(&vec![&e, first, other.clone(), second]);
    assert_eq!(batch, vec![&e, hash.clone(), other.slice(0..32), hash]);
}
