//! What the deployed P-256 passkey verifier accepts and refuses. Manatee Wallet did
//! not write it, and relies on each of these properties: `spec/formats.md`
//! section 10 states them.
use p256::ecdsa::Signature;
use soroban_sdk::{vec, xdr::ToXdr, Bytes, BytesN, Error};

use crate::{
    keys::{sha256, Passkey, WebAuthnSigData, BE, BS, RP_ID, UP, UV},
    world::{webauthn, World},
};

const DIGEST: [u8; 32] = [0x5A; 32];

fn setup() -> (World, webauthn::Client<'static>, Passkey) {
    let w = World::new();
    let client = webauthn::Client::new(&w.e, &w.webauthn);
    (w, client, Passkey::new(1))
}

fn bytes(w: &World, data: &[u8]) -> Bytes {
    Bytes::from_slice(&w.e, data)
}

/// Verifies an assertion made of the given parts, signed by `passkey`.
fn verify(
    w: &World,
    client: &webauthn::Client,
    passkey: &Passkey,
    key_data: &[u8],
    authenticator_data: &[u8],
    client_data: &[u8],
) -> Result<bool, Error> {
    let signature = passkey.sign_raw(authenticator_data, client_data);
    verify_signed(w, client, key_data, authenticator_data, client_data, &signature)
}

fn verify_signed(
    w: &World,
    client: &webauthn::Client,
    key_data: &[u8],
    authenticator_data: &[u8],
    client_data: &[u8],
    signature: &[u8; 64],
) -> Result<bool, Error> {
    let sig_data = WebAuthnSigData {
        signature: BytesN::from_array(&w.e, signature),
        authenticator_data: bytes(w, authenticator_data),
        client_data: bytes(w, client_data),
    };
    match client.try_verify(&bytes(w, &DIGEST), &bytes(w, key_data), &sig_data.to_xdr(&w.e)) {
        Ok(Ok(valid)) => Ok(valid),
        Err(Ok(error)) => Err(error),
        other => panic!("unexpected result: {other:?}"),
    }
}

fn code(error: webauthn::WebAuthnError) -> Result<bool, Error> {
    Err(Error::from_contract_error(error as u32))
}

fn good_client_data() -> std::vec::Vec<u8> {
    Passkey::client_data(&DIGEST, "webauthn.get")
}

#[test]
fn accepts_an_assertion_from_a_browser() {
    let (w, client, passkey) = setup();

    let result = verify(
        &w,
        &client,
        &passkey,
        &passkey.key_data(),
        &passkey.authenticator_data(),
        &good_client_data(),
    );

    assert_eq!(result, Ok(true));
}

#[test]
fn reads_only_the_first_65_bytes_of_key_data() {
    let (w, client, passkey) = setup();
    let authenticator_data = passkey.authenticator_data();
    let public_key = passkey.public_key();

    // The bare key, the wallet's layout, and the longest key_data an
    // account stores.
    let mut longest = public_key.to_vec();
    longest.resize(256, 0xEE);
    for key_data in [public_key.to_vec(), passkey.key_data(), longest] {
        assert_eq!(
            verify(&w, &client, &passkey, &key_data, &authenticator_data, &good_client_data()),
            Ok(true)
        );
        assert_eq!(client.canonicalize_key(&bytes(&w, &key_data)), bytes(&w, &public_key));
    }

    // Two key_data values of one key are one key.
    let other = Passkey::new(2);
    let batch = client.batch_canonicalize_key(&vec![
        &w.e,
        bytes(&w, &passkey.key_data()),
        bytes(&w, &other.key_data()),
        bytes(&w, &public_key),
    ]);
    assert_eq!(
        batch,
        vec![&w.e, bytes(&w, &public_key), bytes(&w, &other.public_key()), bytes(&w, &public_key)]
    );
}

#[test]
fn refuses_key_data_shorter_than_a_public_key() {
    let (w, client, passkey) = setup();
    let short = &passkey.public_key()[..64];

    // The deployed build fails here without one of its own error codes.
    assert!(verify(
        &w,
        &client,
        &passkey,
        short,
        &passkey.authenticator_data(),
        &good_client_data()
    )
    .is_err());
    assert!(client.try_canonicalize_key(&bytes(&w, short)).is_err());
}

#[test]
fn refuses_another_challenge() {
    let (w, client, passkey) = setup();
    let authenticator_data = passkey.authenticator_data();
    let key_data = passkey.key_data();
    let expected = code(webauthn::WebAuthnError::ChallengeInvalid);

    // The digest of another transaction.
    let other = Passkey::client_data(&[0x5B; 32], "webauthn.get");
    assert_eq!(verify(&w, &client, &passkey, &key_data, &authenticator_data, &other), expected);

    // The right digest in base64url with padding, or in plain base64.
    let padded = std::string::String::from_utf8(good_client_data())
        .unwrap()
        .replace("\",\"origin", "=\",\"origin");
    assert_eq!(
        verify(&w, &client, &passkey, &key_data, &authenticator_data, padded.as_bytes()),
        expected
    );
}

#[test]
fn refuses_an_assertion_that_is_not_a_sign_in() {
    let (w, client, passkey) = setup();

    // What a browser signs when a passkey is created.
    let create = Passkey::client_data(&DIGEST, "webauthn.create");

    assert_eq!(
        verify(&w, &client, &passkey, &passkey.key_data(), &passkey.authenticator_data(), &create),
        code(webauthn::WebAuthnError::TypeFieldInvalid)
    );
}

#[test]
fn accepts_client_data_with_more_fields_up_to_1024_bytes() {
    let (w, client, passkey) = setup();
    let authenticator_data = passkey.authenticator_data();
    let key_data = passkey.key_data();
    let base = std::string::String::from_utf8(good_client_data()).unwrap();
    let with_extra = |length: usize| {
        let head = &base[..base.len() - 1];
        let fixed = head.len() + ",\"other\":\"\"}".len();
        std::format!("{head},\"other\":\"{}\"}}", "x".repeat(length - fixed))
    };

    let largest = with_extra(1024);
    assert_eq!(largest.len(), 1024);
    assert_eq!(
        verify(&w, &client, &passkey, &key_data, &authenticator_data, largest.as_bytes()),
        Ok(true)
    );

    let too_large = with_extra(1025);
    assert_eq!(
        verify(&w, &client, &passkey, &key_data, &authenticator_data, too_large.as_bytes()),
        code(webauthn::WebAuthnError::ClientDataTooLong)
    );
}

#[test]
fn refuses_client_data_that_is_not_json() {
    let (w, client, passkey) = setup();

    assert_eq!(
        verify(&w, &client, &passkey, &passkey.key_data(), &passkey.authenticator_data(), b"hello"),
        code(webauthn::WebAuthnError::JsonParseError)
    );
}

#[test]
fn requires_the_user_to_be_present_and_verified() {
    let (w, client, passkey) = setup();
    let key_data = passkey.key_data();
    let cases = [
        (UP | UV, Ok(true)),
        (UP | UV | BE, Ok(true)),
        (UP | UV | BE | BS, Ok(true)),
        (UP, code(webauthn::WebAuthnError::VerifiedBitNotSet)),
        (UV, code(webauthn::WebAuthnError::PresentBitNotSet)),
        (0, code(webauthn::WebAuthnError::PresentBitNotSet)),
        // Backed up without being eligible for backup cannot happen.
        (UP | UV | BS, code(webauthn::WebAuthnError::BackupEligibilityAndStateNotSet)),
    ];

    for (flags, expected) in cases {
        passkey.flags.set(flags);
        let result = verify(
            &w,
            &client,
            &passkey,
            &key_data,
            &passkey.authenticator_data(),
            &good_client_data(),
        );
        assert_eq!(result, expected, "flags {flags:#04x}");
    }
}

#[test]
fn refuses_authenticator_data_that_is_too_short() {
    let (w, client, passkey) = setup();
    let authenticator_data = passkey.authenticator_data();
    assert_eq!(authenticator_data.len(), 37);

    assert_eq!(
        verify(
            &w,
            &client,
            &passkey,
            &passkey.key_data(),
            &authenticator_data[..36],
            &good_client_data()
        ),
        code(webauthn::WebAuthnError::AuthDataFormatInvalid)
    );
}

#[test]
fn accepts_authenticator_data_with_extensions_after_the_counter() {
    let (w, client, passkey) = setup();
    let mut authenticator_data = passkey.authenticator_data();
    authenticator_data.extend_from_slice(&[0xA1, 0x63, 0x70, 0x72, 0x66, 0xF5]);

    assert_eq!(
        verify(
            &w,
            &client,
            &passkey,
            &passkey.key_data(),
            &authenticator_data,
            &good_client_data()
        ),
        Ok(true)
    );
}

#[test]
fn refuses_a_signature_by_another_key_or_over_other_data() {
    let (w, client, passkey) = setup();
    let other = Passkey::new(2);
    let authenticator_data = passkey.authenticator_data();
    let client_data = good_client_data();

    // Another passkey's signature, presented for this key.
    assert!(verify(&w, &client, &other, &passkey.key_data(), &authenticator_data, &client_data)
        .is_err());

    // This passkey's signature, with the counter changed afterwards.
    let signature = passkey.sign_raw(&authenticator_data, &client_data);
    let mut changed = authenticator_data.clone();
    changed[36] ^= 1;
    assert!(verify_signed(&w, &client, &passkey.key_data(), &changed, &client_data, &signature)
        .is_err());
}

#[test]
fn refuses_a_signature_with_a_high_s() {
    let (w, client, passkey) = setup();
    let authenticator_data = passkey.authenticator_data();
    let client_data = good_client_data();
    let low = passkey.sign_raw(&authenticator_data, &client_data);

    // The other valid form of the same signature: s replaced by n - s.
    // Authenticators produce either, so a wallet must convert.
    let signature = Signature::from_slice(&low).unwrap();
    let (r, s) = signature.split_scalars();
    let high: [u8; 64] = Signature::from_scalars(r, -*s).unwrap().to_bytes().into();
    assert_ne!(high, low);

    assert_eq!(
        verify_signed(&w, &client, &passkey.key_data(), &authenticator_data, &client_data, &low),
        Ok(true)
    );
    assert!(verify_signed(
        &w,
        &client,
        &passkey.key_data(),
        &authenticator_data,
        &client_data,
        &high
    )
    .is_err());
}

#[test]
fn does_not_check_the_origin_or_the_rp_id() {
    let (w, client, passkey) = setup();

    // An assertion made for another site verifies just the same. Keeping a
    // passkey of another site out of an account is the wallet's job, when
    // it accepts the passkey.
    let mut authenticator_data = sha256(b"evil.example").to_vec();
    authenticator_data.push(UP | UV);
    authenticator_data.extend_from_slice(&[0, 0, 0, 0]);
    assert_ne!(authenticator_data[..32], sha256(RP_ID.as_bytes()));
    let client_data = std::string::String::from_utf8(good_client_data())
        .unwrap()
        .replace("https://app.manateewallet.com", "https://evil.example");

    assert_eq!(
        verify(
            &w,
            &client,
            &passkey,
            &passkey.key_data(),
            &authenticator_data,
            client_data.as_bytes()
        ),
        Ok(true)
    );
}
