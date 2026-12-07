//! Software stand-ins for what holds keys in the wallet: a passkey
//! authenticator, and the ML-DSA keys derived from a recovery code or from a
//! passkey's PRF output.
use std::cell::Cell;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use ml_dsa::{MlDsa44, MlDsa65, MlDsa87, MlDsaParams, SigningKey as MlDsaSigningKey};
use p256::ecdsa::{
    signature::Signer as _, Signature as P256Signature, SigningKey as P256SigningKey,
};
use sha2::{Digest as _, Sha256};
use soroban_sdk::{contracttype, xdr::ToXdr, Bytes, BytesN, Env};

use crate::world::{account, World};

/// The context string of the ML-DSA verifier.
pub const ML_DSA_CONTEXT: &[u8] = b"manatee-wallet/v1";

pub const RP_ID: &str = "app.manateewallet.com";
pub const ORIGIN: &str = "https://app.manateewallet.com";

/// User present.
pub const UP: u8 = 0x01;
/// User verified.
pub const UV: u8 = 0x04;
/// Backup eligible: the passkey may be synced.
pub const BE: u8 = 0x08;
/// Backup state: the passkey is synced.
pub const BS: u8 = 0x10;

pub fn sha256(data: &[u8]) -> [u8; 32] {
    Sha256::digest(data).into()
}

/// Something that can be a signer of an account rule.
pub trait SignerKey {
    /// The signer as the account stores it.
    fn signer(&self, w: &World) -> account::Signer;
    /// The `sig_data` for the 32-byte authorization digest.
    fn sign(&self, w: &World, digest: &[u8; 32]) -> Bytes;
}

// ################## PASSKEY ##################

/// What the OpenZeppelin WebAuthn verifier expects as `sig_data`, XDR
/// encoded.
#[contracttype]
#[derive(Clone, Debug)]
pub struct WebAuthnSigData {
    pub signature: BytesN<64>,
    pub authenticator_data: Bytes,
    pub client_data: Bytes,
}

/// A P-256 passkey bound to the wallet's domain.
pub struct Passkey {
    key: P256SigningKey,
    pub credential_id: Vec<u8>,
    /// The public key of the fee key the wallet derives from this passkey.
    pub fee_key: [u8; 32],
    /// The flags the authenticator reports.
    pub flags: Cell<u8>,
}

impl Passkey {
    pub fn new(seed: u8) -> Self {
        Passkey {
            key: P256SigningKey::from_slice(&[seed; 32]).unwrap(),
            credential_id: vec![seed; 20],
            fee_key: [seed ^ 0xF0; 32],
            flags: Cell::new(UP | UV | BE | BS),
        }
    }

    /// The uncompressed SEC1 public key.
    pub fn public_key(&self) -> [u8; 65] {
        self.key.verifying_key().to_encoded_point(false).as_bytes().try_into().unwrap()
    }

    /// `public_key || fee_key || credential_id`, see `spec/formats.md`.
    pub fn key_data(&self) -> Vec<u8> {
        let mut out = self.public_key().to_vec();
        out.extend_from_slice(&self.fee_key);
        out.extend_from_slice(&self.credential_id);
        out
    }

    pub fn authenticator_data(&self) -> Vec<u8> {
        let mut out = sha256(RP_ID.as_bytes()).to_vec();
        out.push(self.flags.get());
        out.extend_from_slice(&[0, 0, 0, 0]);
        out
    }

    /// What a browser returns as `clientDataJSON` for `challenge`.
    pub fn client_data(challenge: &[u8], kind: &str) -> Vec<u8> {
        format!(
            r#"{{"type":"{kind}","challenge":"{}","origin":"{ORIGIN}","crossOrigin":false}}"#,
            URL_SAFE_NO_PAD.encode(challenge)
        )
        .into_bytes()
    }

    /// Signs as an authenticator does: over the authenticator data followed
    /// by the hash of the client data. Returns `r || s` with a low `s`.
    pub fn sign_raw(&self, authenticator_data: &[u8], client_data: &[u8]) -> [u8; 64] {
        let mut message = authenticator_data.to_vec();
        message.extend_from_slice(&sha256(client_data));
        let signature: P256Signature = self.key.sign(&message);
        let signature = signature.normalize_s().unwrap_or(signature);
        signature.to_bytes().into()
    }

    /// A complete assertion for `challenge`.
    pub fn assertion(&self, e: &Env, challenge: &[u8]) -> WebAuthnSigData {
        let authenticator_data = self.authenticator_data();
        let client_data = Self::client_data(challenge, "webauthn.get");
        let signature = self.sign_raw(&authenticator_data, &client_data);
        WebAuthnSigData {
            signature: BytesN::from_array(e, &signature),
            authenticator_data: Bytes::from_slice(e, &authenticator_data),
            client_data: Bytes::from_slice(e, &client_data),
        }
    }
}

impl SignerKey for Passkey {
    fn signer(&self, w: &World) -> account::Signer {
        account::Signer::External(w.webauthn.clone(), Bytes::from_slice(&w.e, &self.key_data()))
    }

    fn sign(&self, w: &World, digest: &[u8; 32]) -> Bytes {
        self.assertion(&w.e, digest).to_xdr(&w.e)
    }
}

// ################## ML-DSA ##################

// ################## ML-DSA PASSKEY ##################

/// What the ML-DSA passkey verifier expects as `sig_data`, XDR encoded.
#[contracttype]
#[derive(Clone, Debug)]
pub struct WebAuthnMlDsaSigData {
    pub authenticator_data: Bytes,
    pub client_data: Bytes,
    pub public_key: Bytes,
    pub signature: Bytes,
}

/// A passkey whose own key is ML-DSA (RFC 9964), as 1Password creates
/// them: it signs `authenticator_data || sha256(client_data)` with pure
/// ML-DSA and an empty context.
pub struct NativePasskey {
    set: MlDsaSet,
    seed: [u8; 32],
    pub credential_id: Vec<u8>,
    pub fee_key: [u8; 32],
}

impl NativePasskey {
    /// An ML-DSA-87 passkey.
    pub fn new(seed: u8) -> Self {
        Self::with_set(MlDsaSet::L87, seed)
    }

    pub fn with_set(set: MlDsaSet, seed: u8) -> Self {
        NativePasskey {
            set,
            seed: [seed ^ 0x3C; 32],
            credential_id: vec![seed; 19],
            fee_key: [seed ^ 0xE0; 32],
        }
    }

    pub fn public_key(&self) -> Vec<u8> {
        MlDsaKey { set: self.set, seed: self.seed, suffix: vec![] }.public_key()
    }

    /// `sha256(public_key) || 0x01 || set || 0x03 || fee_key || credential_id`.
    pub fn key_data(&self) -> Vec<u8> {
        let mut out = sha256(&self.public_key()).to_vec();
        out.extend_from_slice(&[0x01, self.set.byte(), 0x03]);
        out.extend_from_slice(&self.fee_key);
        out.extend_from_slice(&self.credential_id);
        out
    }

    /// A complete assertion for `challenge`.
    pub fn assertion(&self, e: &Env, challenge: &[u8]) -> WebAuthnMlDsaSigData {
        let mut authenticator_data = sha256(RP_ID.as_bytes()).to_vec();
        authenticator_data.push(UP | UV | BE | BS);
        authenticator_data.extend_from_slice(&[0, 0, 0, 0]);
        let client_data = Passkey::client_data(challenge, "webauthn.get");
        let mut message = authenticator_data.clone();
        message.extend_from_slice(&sha256(&client_data));
        let key = MlDsaKey { set: self.set, seed: self.seed, suffix: vec![] };
        WebAuthnMlDsaSigData {
            authenticator_data: Bytes::from_slice(e, &authenticator_data),
            client_data: Bytes::from_slice(e, &client_data),
            public_key: Bytes::from_slice(e, &self.public_key()),
            signature: Bytes::from_slice(e, &key.sign_raw(&message, b"")),
        }
    }
}

impl SignerKey for NativePasskey {
    fn signer(&self, w: &World) -> account::Signer {
        account::Signer::External(
            w.webauthn_mldsa.clone(),
            Bytes::from_slice(&w.e, &self.key_data()),
        )
    }

    fn sign(&self, w: &World, digest: &[u8; 32]) -> Bytes {
        self.assertion(&w.e, digest).to_xdr(&w.e)
    }
}

/// An ML-DSA parameter set.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum MlDsaSet {
    L44,
    L65,
    L87,
}

impl MlDsaSet {
    /// The byte that names the set in `key_data`, see `spec/formats.md`.
    pub fn byte(self) -> u8 {
        match self {
            MlDsaSet::L44 => 0x2C,
            MlDsaSet::L65 => 0x41,
            MlDsaSet::L87 => 0x57,
        }
    }
}

fn public_key_of<P: MlDsaParams>(seed: &[u8; 32]) -> Vec<u8> {
    let key = MlDsaSigningKey::<P>::from_seed(&(*seed).into());
    key.expanded_key().verifying_key().encode().as_slice().to_vec()
}

fn sign_with<P: MlDsaParams>(seed: &[u8; 32], message: &[u8], context: &[u8]) -> Vec<u8> {
    let key = MlDsaSigningKey::<P>::from_seed(&(*seed).into());
    key.expanded_key().sign_deterministic(message, context).unwrap().encode().as_slice().to_vec()
}

/// An ML-DSA key made from a 32-byte seed, as the wallet derives them.
pub struct MlDsaKey {
    set: MlDsaSet,
    seed: [u8; 32],
    /// What follows the public key hash in `key_data`.
    pub suffix: Vec<u8>,
}

impl MlDsaKey {
    /// An ML-DSA-87 key.
    pub fn from_seed(seed: [u8; 32], suffix: Vec<u8>) -> Self {
        MlDsaKey { set: MlDsaSet::L87, seed, suffix }
    }

    /// The key of a recovery code: version 1, ML-DSA-87, role recovery, then
    /// the backup fee signer and the fee account.
    pub fn recovery(seed: u8) -> Self {
        let mut suffix = vec![0x01, MlDsaSet::L87.byte(), 0x01];
        suffix.extend_from_slice(&[seed ^ 0xA0; 32]);
        suffix.extend_from_slice(&[seed ^ 0xB0; 32]);
        Self::from_seed([seed; 32], suffix)
    }

    /// The key that hardens a passkey: version 1, ML-DSA-87, role hardening.
    pub fn hardening(seed: u8) -> Self {
        Self::hardening_with(MlDsaSet::L87, seed)
    }

    /// A hardening key of another parameter set, to compare their costs.
    pub fn hardening_with(set: MlDsaSet, seed: u8) -> Self {
        MlDsaKey { set, seed: [seed; 32], suffix: vec![0x01, set.byte(), 0x02] }
    }

    pub fn public_key(&self) -> Vec<u8> {
        match self.set {
            MlDsaSet::L44 => public_key_of::<MlDsa44>(&self.seed),
            MlDsaSet::L65 => public_key_of::<MlDsa65>(&self.seed),
            MlDsaSet::L87 => public_key_of::<MlDsa87>(&self.seed),
        }
    }

    /// `sha256(public_key) || suffix`, see `spec/formats.md`.
    pub fn key_data(&self) -> Vec<u8> {
        let mut out = sha256(&self.public_key()).to_vec();
        out.extend_from_slice(&self.suffix);
        out
    }

    pub fn sign_raw(&self, message: &[u8], context: &[u8]) -> Vec<u8> {
        match self.set {
            MlDsaSet::L44 => sign_with::<MlDsa44>(&self.seed, message, context),
            MlDsaSet::L65 => sign_with::<MlDsa65>(&self.seed, message, context),
            MlDsaSet::L87 => sign_with::<MlDsa87>(&self.seed, message, context),
        }
    }

    /// `public_key || signature`: the verifier's `sig_data`.
    pub fn sig_data(&self, message: &[u8]) -> Vec<u8> {
        let mut out = self.public_key();
        out.extend_from_slice(&self.sign_raw(message, ML_DSA_CONTEXT));
        out
    }
}

impl MlDsaKey {
    /// The signer of this key, for building an operation by hand.
    pub fn signer_for(&self, w: &World) -> account::Signer {
        self.signer(w)
    }
}

impl SignerKey for MlDsaKey {
    fn signer(&self, w: &World) -> account::Signer {
        account::Signer::External(w.mldsa.clone(), Bytes::from_slice(&w.e, &self.key_data()))
    }

    fn sign(&self, w: &World, digest: &[u8; 32]) -> Bytes {
        Bytes::from_slice(&w.e, &self.sig_data(digest))
    }
}
