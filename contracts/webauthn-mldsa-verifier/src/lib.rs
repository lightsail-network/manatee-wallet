//! # Manatee WebAuthn ML-DSA verifier
//!
//! Checks signatures of passkeys whose key is ML-DSA: COSE algorithms -48,
//! -49 and -50 (ML-DSA-44, 65 and 87, RFC 9964). It is the counterpart of
//! OpenZeppelin's WebAuthn verifier for P-256 passkeys, and does the same
//! WebAuthn checks in the same order (`stellar-accounts` 0.8.0,
//! `verifiers::webauthn`, ported here because that crate cannot be built
//! with the SDK that has the ML-DSA host functions). Only the key and the
//! final signature check differ. Like OpenZeppelin's, it does not check the
//! origin or the relying party: the wallet checks those when it adds a key.
//!
//! **`key_data`**, 68 to 256 bytes:
//!
//! ```text
//! sha256(public_key)(32) || 0x01 layout || parameter set || 0x03 role || fee_key(32) || credential_id(1..)
//! ```
//!
//! The parameter set byte is `0x2C`, `0x41` or `0x57` for ML-DSA-44, 65 or
//! 87, and is enforced: a key of another set is refused. The fee key and
//! the credential id are for the wallet; this verifier does not read them.
//! The public key itself is too large for `key_data` (OpenZeppelin allows
//! 256 bytes) and comes with every signature.
//!
//! **`sig_data`**: the XDR of a [`WebAuthnMlDsaSigData`].
//!
//! **The signature**: pure ML-DSA with an empty context, over
//! `authenticator_data || sha256(client_data)`, as WebAuthn and RFC 9964
//! define it. The challenge in the client data is the base64url encoding,
//! without padding, of the 32-byte `hash` the account passes.
//!
//! No administrator, no storage, no upgrade.
//!
//! The WebAuthn checks are ported from OpenZeppelin Stellar Contracts,
//! Copyright (c) 2024 OpenZeppelin, under the MIT licence in
//! `contracts/LICENSE-OpenZeppelin`.
#![no_std]

use serde::Deserialize;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, xdr::FromXdr, Bytes,
    BytesN, Env, Vec,
};

#[cfg(test)]
mod test;

/// The layout of `key_data` this verifier reads.
pub const LAYOUT: u8 = 0x01;
/// The role byte of a passkey's own ML-DSA key in `key_data`. (The wallet's
/// raw ML-DSA keys use 0x01 for a recovery code and 0x02 for hardening.)
pub const ROLE_PASSKEY: u8 = 0x03;
/// `key_data` up to and including the fee key.
pub const KEY_DATA_FIXED_LEN: u32 = 32 + 3 + 32;
/// What OpenZeppelin accounts allow for any `key_data`.
pub const KEY_DATA_MAX_LEN: u32 = 256;
/// As in OpenZeppelin's WebAuthn verifier.
pub const CLIENT_DATA_MAX_LEN: u32 = 1024;
/// RP ID hash, flags and signature counter.
pub const AUTHENTICATOR_DATA_MIN_LEN: u32 = 37;

const FLAG_UP: u8 = 0x01;
const FLAG_UV: u8 = 0x04;
const FLAG_BE: u8 = 0x08;
const FLAG_BS: u8 = 0x10;

/// What `sig_data` holds, XDR encoded.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct WebAuthnMlDsaSigData {
    /// As the authenticator returned it.
    pub authenticator_data: Bytes,
    /// The `clientDataJSON` bytes as the browser returned them.
    pub client_data: Bytes,
    /// The raw ML-DSA public key, whose hash is in `key_data`.
    pub public_key: Bytes,
    /// The raw ML-DSA signature.
    pub signature: Bytes,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum WebAuthnMlDsaError {
    /// `key_data` is not laid out as this verifier reads it.
    KeyDataInvalid = 4400,
    /// `sig_data` is not a [`WebAuthnMlDsaSigData`], or its key or signature
    /// has the wrong length for the parameter set in `key_data`.
    SigDataInvalid = 4401,
    /// The public key is not the one `key_data` commits to.
    PublicKeyMismatch = 4402,
    /// `hash` is not 32 bytes.
    SignaturePayloadInvalid = 4403,
    /// The client data is longer than 1024 bytes.
    ClientDataTooLong = 4404,
    /// The client data is not JSON with a `type` and a `challenge`.
    JsonParseError = 4405,
    /// The client data's `type` is not `webauthn.get`.
    TypeFieldInvalid = 4406,
    /// The client data's `challenge` is not the base64url of `hash`.
    ChallengeInvalid = 4407,
    /// The authenticator data is shorter than 37 bytes.
    AuthDataFormatInvalid = 4408,
    /// The user-present flag is not set.
    PresentBitNotSet = 4409,
    /// The user-verified flag is not set.
    VerifiedBitNotSet = 4410,
    /// The backup-state flag is set without the backup-eligible flag.
    BackupEligibilityAndStateNotSet = 4411,
}

#[derive(Clone, Copy)]
enum ParameterSet {
    MlDsa44,
    MlDsa65,
    MlDsa87,
}

impl ParameterSet {
    fn from_byte(byte: u8) -> Option<Self> {
        match byte {
            0x2C => Some(ParameterSet::MlDsa44),
            0x41 => Some(ParameterSet::MlDsa65),
            0x57 => Some(ParameterSet::MlDsa87),
            _ => None,
        }
    }
}

/// The two members of the client data this verifier reads. Other members
/// are ignored, as in OpenZeppelin's verifier.
#[derive(Deserialize)]
struct ClientDataJson<'a> {
    challenge: &'a str,
    #[serde(rename = "type")]
    type_field: &'a str,
}

#[contract]
pub struct WebAuthnMlDsaVerifier;

#[contractimpl]
impl WebAuthnMlDsaVerifier {
    /// Verifies a passkey's assertion over `hash`, for the key `key_data`
    /// commits to. Returns `true`, or fails: this function never returns
    /// `false`.
    ///
    /// # Arguments
    ///
    /// * `hash` - The 32 bytes that were signed: a smart account's
    ///   authorization digest. The client data's challenge must be its
    ///   base64url encoding.
    /// * `key_data` - See the crate documentation.
    /// * `sig_data` - The XDR of a [`WebAuthnMlDsaSigData`].
    ///
    /// # Errors
    ///
    /// The variants of [`WebAuthnMlDsaError`], and a host error if the
    /// signature does not verify.
    pub fn verify(e: Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool {
        let set = parameter_set(&e, &key_data);
        let hash: BytesN<32> = hash
            .try_into()
            .unwrap_or_else(|_| panic_with_error!(&e, WebAuthnMlDsaError::SignaturePayloadInvalid));
        let WebAuthnMlDsaSigData { authenticator_data, client_data, public_key, signature } =
            WebAuthnMlDsaSigData::from_xdr(&e, &sig_data)
                .unwrap_or_else(|_| panic_with_error!(&e, WebAuthnMlDsaError::SigDataInvalid));

        // The key: the set's length, and the one key_data commits to.
        let key_hash: BytesN<32> = key_data
            .slice(0..32)
            .try_into()
            .unwrap_or_else(|_| panic_with_error!(&e, WebAuthnMlDsaError::KeyDataInvalid));

        // The WebAuthn checks, as OpenZeppelin's verifier makes them.
        check_client_data(&e, &client_data, &hash);
        check_authenticator_data(&e, &authenticator_data);

        let mut message = authenticator_data;
        message.extend_from_array(&e.crypto().sha256(&client_data).to_array());
        let context = Bytes::new(&e);

        match set {
            ParameterSet::MlDsa44 => {
                let (key, sig) =
                    key_and_signature::<1312, 2420>(&e, &key_hash, public_key, signature);
                e.crypto().ml_dsa_44_verify(&key, &message, &sig, &context);
            }
            ParameterSet::MlDsa65 => {
                let (key, sig) =
                    key_and_signature::<1952, 3309>(&e, &key_hash, public_key, signature);
                e.crypto().ml_dsa_65_verify(&key, &message, &sig, &context);
            }
            ParameterSet::MlDsa87 => {
                let (key, sig) =
                    key_and_signature::<2592, 4627>(&e, &key_hash, public_key, signature);
                e.crypto().ml_dsa_87_verify(&key, &message, &sig, &context);
            }
        }

        true
    }

    /// Returns the part of `key_data` that identifies the key: its first 32
    /// bytes, the hash of the public key. Two `key_data` values that differ
    /// only in the fee key or the credential id are the same key.
    ///
    /// # Errors
    ///
    /// * [`WebAuthnMlDsaError::KeyDataInvalid`] - `key_data` is not laid out
    ///   as this verifier reads it.
    pub fn canonicalize_key(e: Env, key_data: Bytes) -> Bytes {
        parameter_set(&e, &key_data);
        key_data.slice(0..32)
    }

    /// [`Self::canonicalize_key`] for several keys, in the same order.
    pub fn batch_canonicalize_key(e: Env, key_data: Vec<Bytes>) -> Vec<Bytes> {
        let mut out = Vec::new(&e);
        for key in key_data.iter() {
            parameter_set(&e, &key);
            out.push_back(key.slice(0..32));
        }
        out
    }
}

/// Checks the layout of `key_data` and returns the parameter set it names.
fn parameter_set(e: &Env, key_data: &Bytes) -> ParameterSet {
    let len = key_data.len();
    if len <= KEY_DATA_FIXED_LEN || len > KEY_DATA_MAX_LEN {
        panic_with_error!(e, WebAuthnMlDsaError::KeyDataInvalid);
    }
    if key_data.get_unchecked(32) != LAYOUT || key_data.get_unchecked(34) != ROLE_PASSKEY {
        panic_with_error!(e, WebAuthnMlDsaError::KeyDataInvalid);
    }
    ParameterSet::from_byte(key_data.get_unchecked(33))
        .unwrap_or_else(|| panic_with_error!(e, WebAuthnMlDsaError::KeyDataInvalid))
}

/// The public key and signature as fixed-size values, after checking their
/// lengths and that the key is the one `key_hash` commits to.
fn key_and_signature<const PK: usize, const SIG: usize>(
    e: &Env,
    key_hash: &BytesN<32>,
    public_key: Bytes,
    signature: Bytes,
) -> (BytesN<PK>, BytesN<SIG>) {
    let public_key: BytesN<PK> = public_key
        .try_into()
        .unwrap_or_else(|_| panic_with_error!(e, WebAuthnMlDsaError::SigDataInvalid));
    let signature: BytesN<SIG> = signature
        .try_into()
        .unwrap_or_else(|_| panic_with_error!(e, WebAuthnMlDsaError::SigDataInvalid));
    if e.crypto().sha256(&public_key.clone().into()).to_bytes() != *key_hash {
        panic_with_error!(e, WebAuthnMlDsaError::PublicKeyMismatch);
    }
    (public_key, signature)
}

/// The client data checks of OpenZeppelin's WebAuthn verifier: at most 1024
/// bytes, JSON whose `type` is `webauthn.get` and whose `challenge` is the
/// base64url of `hash`.
fn check_client_data(e: &Env, client_data: &Bytes, hash: &BytesN<32>) {
    if client_data.len() > CLIENT_DATA_MAX_LEN {
        panic_with_error!(e, WebAuthnMlDsaError::ClientDataTooLong);
    }
    let buffer = client_data.to_buffer::<{ CLIENT_DATA_MAX_LEN as usize }>();
    let (client_data_json, _): (ClientDataJson, _) =
        serde_json_core::de::from_slice(buffer.as_slice())
            .unwrap_or_else(|_| panic_with_error!(e, WebAuthnMlDsaError::JsonParseError));

    if client_data_json.type_field != "webauthn.get" {
        panic_with_error!(e, WebAuthnMlDsaError::TypeFieldInvalid);
    }

    let mut expected = [0u8; 43];
    base64_url_encode(&mut expected, &hash.to_array());
    if client_data_json.challenge.as_bytes() != expected {
        panic_with_error!(e, WebAuthnMlDsaError::ChallengeInvalid);
    }
}

/// The authenticator data checks of OpenZeppelin's WebAuthn verifier: at
/// least 37 bytes, user present, user verified, and backed up only if
/// eligible for backup.
fn check_authenticator_data(e: &Env, authenticator_data: &Bytes) {
    if authenticator_data.len() < AUTHENTICATOR_DATA_MIN_LEN {
        panic_with_error!(e, WebAuthnMlDsaError::AuthDataFormatInvalid);
    }
    let flags = authenticator_data.get_unchecked(32);
    if flags & FLAG_UP == 0 {
        panic_with_error!(e, WebAuthnMlDsaError::PresentBitNotSet);
    }
    if flags & FLAG_UV == 0 {
        panic_with_error!(e, WebAuthnMlDsaError::VerifiedBitNotSet);
    }
    if flags & FLAG_BE == 0 && flags & FLAG_BS != 0 {
        panic_with_error!(e, WebAuthnMlDsaError::BackupEligibilityAndStateNotSet);
    }
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Base64url without padding of 32 bytes: 43 characters. The same encoder as
/// OpenZeppelin's, for this one length.
fn base64_url_encode(dst: &mut [u8; 43], src: &[u8; 32]) {
    let mut di = 0;
    let mut si = 0;
    while si + 3 <= src.len() {
        let val = (src[si] as usize) << 16 | (src[si + 1] as usize) << 8 | (src[si + 2] as usize);
        dst[di] = ALPHABET[val >> 18 & 0x3F];
        dst[di + 1] = ALPHABET[val >> 12 & 0x3F];
        dst[di + 2] = ALPHABET[val >> 6 & 0x3F];
        dst[di + 3] = ALPHABET[val & 0x3F];
        si += 3;
        di += 4;
    }
    // 32 = 3 * 10 + 2: two bytes are left, which make three characters.
    let val = (src[si] as usize) << 16 | (src[si + 1] as usize) << 8;
    dst[di] = ALPHABET[val >> 18 & 0x3F];
    dst[di + 1] = ALPHABET[val >> 12 & 0x3F];
    dst[di + 2] = ALPHABET[val >> 6 & 0x3F];
}
