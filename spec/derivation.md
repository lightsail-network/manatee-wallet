# Reproducing the Manatee Wallet test vectors

This note pins down, without reference to any library, the algorithms and parameters behind `formats.md` (draft v1) and the vectors in `vectors/`. `formats.md` defines *what* is derived and encoded; this file fixes *how*, where `formats.md` leaves a choice. The reference implementation is `packages/core`; `packages/core/crosscheck/` recomputes `recovery-code.json`, `passkey.json`, `encodings.json` and `messages.json` with the Go standard library and Python, sharing no code with it.

## Primitives

| Name | Definition |
|---|---|
| SHA-256, SHA-512 | FIPS 180-4 |
| PBKDF2-HMAC-SHA512 | RFC 8018 §5.2 with HMAC-SHA-512 |
| HKDF-SHA-512 | RFC 5869, Extract then Expand. "Empty salt" is the zero-length string, which RFC 5869 treats the same as 64 zero bytes. Output length `L = 32`. `info` is the exact byte string given; there is no length prefix or terminator |
| Ed25519 | RFC 8032 §5.1 (pure Ed25519, no context). The 32-byte seed *is* the private key; the public key is derived from `SHA-512(seed)` as the RFC specifies. Signatures are deterministic, so the vectors fix them exactly |
| ML-DSA | FIPS 204 (final, August 2024). Key generation from a seed is `ML-DSA.KeyGen_internal(ξ)` (Algorithm 6) with `ξ` = the 32-byte seed. FIPS 204 final expands `ξ || IntegerToBytes(k, 1) || IntegerToBytes(ℓ, 1)` (for ML-DSA-87, `k = 8`, `ℓ = 7`); the 2023 draft did not append `k, ℓ`, so a draft implementation gives different keys. Public key 2592 bytes, secret key 4896 bytes, signature 4627 bytes |

Known-good ways to get `KeyGen_internal(seed)`: Go 1.27 `mldsa.NewPrivateKey(mldsa.MLDSA87(), seed)`; OpenSSL 3.5 `openssl genpkey -algorithm ML-DSA-87 -pkeyopt hexseed:<seed>`; `@noble/post-quantum` 0.7 `ml_dsa87.keygen(seed)`. All three agree with the vectors.

## Recovery code (section 1)

1. Normalise: apply Unicode NFKD; apply the Unicode default full lower-case mapping (no locale tailoring); replace every maximal run of code points with the Unicode `White_Space` property by one U+0020; remove a leading and a trailing U+0020. `White_Space` is exactly U+0009–U+000D, U+0020, U+0085, U+00A0, U+1680, U+2000–U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 (Rust `char::is_whitespace`, JavaScript `/\p{White_Space}/u`). U+200B and U+FEFF are *not* white space; they stay inside a word, which then is not in the list.
2. Split on U+0020. Validate, and report problems in this order: `word-count` (not exactly 24 words; an empty input has 0); `unknown-words` (a word not in the English BIP-39 list, `bip-0039/english.txt`, SHA-256 `2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda`; positions count from 1; no prefix matching); `checksum`, checked only if neither of the others applies: concatenate the 11-bit big-endian word indices (264 bits); the first 256 bits are the entropy and the last 8 bits must equal the first byte of `SHA-256(entropy)`.
3. `seed64 = PBKDF2-HMAC-SHA512(P = UTF-8(normalised), S = "mnemonic", c = 2048, dkLen = 64)`. After validation the normalised string is ASCII.

## Derived keys (sections 2 and 3)

`seed = HKDF-SHA-512(ikm, salt = "", info, L = 32)`, then the key pair from `seed` as above.

| Key | `ikm` | `info` (bytes) | `info` length | Key pair |
|---|---|---|---|---|
| Recovery signing | `seed64` | `"manatee-wallet/recovery/ml-dsa-87/v1"` | 36 | ML-DSA-87 |
| Lookup | `seed64` | `"manatee-wallet/recovery/index-ed25519/v1"` | 40 | Ed25519 |
| Backup fee signer | `seed64` | `"manatee-wallet/recovery/fee-signer-ed25519/v1"` | 45 | Ed25519 |
| Hardening | `prf` | `"manatee-wallet/hardening/ml-dsa-87/v1" ‖ contract_id(32)` | 37 + 32 | ML-DSA-87 |
| Fee | `prf` | `"manatee-wallet/fee/ed25519/v1" ‖ contract_id(32) ‖ 0x00` | 29 + 32 + 1 | Ed25519 |

`contract_id` is the raw 32-byte contract id (the payload of the `C…` strkey), not the strkey text.

## ML-DSA signatures (section 6)

Pure ML-DSA (`ML-DSA.Sign`, FIPS 204 Algorithm 2) with `ctx = "manatee-wallet/v1"` (17 bytes): the internal message is `0x00 ‖ 0x11 ‖ ctx ‖ digest`. Not HashML-DSA. The wallet signs hedged (fresh `rnd`); the vector in `messages.json` uses the deterministic variant (`rnd` = 32 zero bytes) so that its bytes are fixed. Go: `SignDeterministic(msg, &mldsa.Options{Context: "manatee-wallet/v1"})`.

## Stellar encodings

**StrKey** (SEP-23): `base32(version ‖ payload ‖ crc16)`, RFC 4648 alphabet without padding; the unused bits of the last character must be zero. `crc16` is CRC-16/XMODEM (polynomial 0x1021, initial value 0, no reflection, no final XOR) over `version ‖ payload`, appended little-endian.

| Prefix | `version` | Payload | Characters |
|---|---|---|---|
| `G` | `0x30` (`6 << 3`) | Ed25519 public key (32) | 56 |
| `C` | `0x10` (`2 << 3`) | contract id (32) | 56 |
| `M` | `0x60` (`12 << 3`) | Ed25519 public key (32) ‖ id (8, big-endian) | 69 |
| `W` | `0xb0` (`22 << 3`) | contract id (32) ‖ id (8, big-endian) | 69 |

In XDR the muxed forms are `SCAddress` types 2 (`MuxedEd25519Account { uint64 id; uint256 ed25519; }`) and 5 (`MuxedContract { uint64 id; ContractID contractId; }`): the id comes *first* there, unlike in the strkey.

**XDR** (RFC 4506; all integers and union tags are 4-byte big-endian):

| Value | Bytes |
|---|---|
| `XDR(Address(C…))` | `00000012` (SCV_ADDRESS) ‖ `00000001` (SC_ADDRESS_TYPE_CONTRACT) ‖ contract_id(32): 40 bytes |
| `XDR(Address(G…))` | `00000012` ‖ `00000000` (SC_ADDRESS_TYPE_ACCOUNT) ‖ `00000000` (PUBLIC_KEY_TYPE_ED25519) ‖ pk(32): 44 bytes |
| `XDR(Vec(a₁…aₙ))` | `00000010` (SCV_VEC) ‖ `00000001` (optional present) ‖ u32 `n` ‖ `XDR(a₁)` ‖ … ‖ `XDR(aₙ)` |

In a Soroban contract, `address.to_xdr(&env)` and `vec.to_xdr(&env)` produce exactly these bytes. The other fields of the section 7 and 8 messages (`ephemeral_pk`, `wasm_hash`, the inner SHA-256) are raw bytes: do **not** use `BytesN::to_xdr`, which would add an `SCV_BYTES` tag and a length.

**Contract id of the deployed account** (section 8): `SHA-256(00000008 (ENVELOPE_TYPE_CONTRACT_ID) ‖ SHA-256(network passphrase) ‖ 00000000 (CONTRACT_ID_PREIMAGE_FROM_ADDRESS) ‖ 00000001 ‖ deployer_id(32) ‖ salt(32))`, `salt = ephemeral_pk`. This is what `env.deployer().with_current_contract(salt)` produces.

The section 7 and 8 signatures are Ed25519 over the 32-byte SHA-256 output (`message`), not over the preimage.

## Contract values (sections 9 and 10)

**Map order.** An `ScMap` must have its keys in the host's order, or the host refuses the value. Compare two values first by `SCValType` number (bool 0 … symbol 15, vec 16, map 17, address 18), then by content: integers numerically; bytes, strings and symbols byte by byte and then by length (a prefix sorts first); vectors element by element and then by length; maps entry by entry (key, then value); addresses by `SCAddressType` number (account 0 before contract 1) and then by the 32-byte payload. Struct field names are symbols, so a struct's keys sort as plain ASCII: `AuthDigestPreimage` is `account`, `context_rule_ids`, `signature_payload`; `AuthPayload` is `context_rule_ids`, `signers`; `ContextRule` is `context_type`, `id`, `name`, `policies`, `policy_ids`, `signer_ids`, `signers`, `valid_until`. For `Map<Signer, Bytes>` this gives: `Delegated` before `External`, then by verifier (so the ML-DSA verifier `0x33…` comes before the P-256 passkey verifier `0x44…` in the vectors), then by `key_data`.

**Authorisation** (section 10). For credentials `SOROBAN_CREDENTIALS_ADDRESS` (1): `signature_payload = SHA-256(00000009 (ENVELOPE_TYPE_SOROBAN_AUTHORIZATION) ‖ network_id(32) ‖ nonce (i64) ‖ signature_expiration_ledger (u32) ‖ XDR(SorobanAuthorizedInvocation))`. For `SOROBAN_CREDENTIALS_ADDRESS_V2` (2), whose credentials struct is the same: `SHA-256(0000000a (ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS) ‖ network_id ‖ nonce ‖ signature_expiration_ledger ‖ XDR(SCAddress) ‖ XDR(SorobanAuthorizedInvocation))`. `digest = SHA-256(XDR(AuthDigestPreimage))`, where `signature_payload` is an `SCV_BYTES` of 32 bytes and `context_rule_ids` a vec of `u32`. The entry's `signature` is the `AuthPayload`.

**P-256 passkey signatures.** The authenticator signs `authenticator_data ‖ SHA-256(clientDataJSON)` with ECDSA P-256 / SHA-256. `sig_data` is the XDR of the struct `{authenticator_data, client_data, signature}` (all `SCV_BYTES`), with `signature = r ‖ s`, each 32 bytes big-endian and `s ≤ ⌊n/2⌋` (otherwise `s := n − s`), `n` = the P-256 group order.

## contracts.json

The fixed world, exactly as listed in the file: testnet passphrase; recovery index `C(0x11…)`, deployer `C(0x22…)`, ML-DSA verifier `C(0x33…)`, P-256 passkey verifier `C(0x44…)` (32 equal bytes each); recovery codes = `recovery-code.json` cases 1 and 2; passkey private scalar `07` × 32, credential id `c1` × 20; PRF output `00 01 … 1f`; ephemeral Ed25519 seed `42` × 32.

1. Account = the contract id derived from the deployer and `ephemeral_pk` (section 8). Fee key and hardening key: section 3 with that contract id and the PRF output; the Relay account is that fee key.
2. Signers: passkey `External(C(0x44…), public_key ‖ fee_pk ‖ credential_id)`; hardening `External(C(0x33…), sha256(pk) ‖ 01 57 02)`; recovery code *i* `External(C(0x33…), sha256(pk) ‖ 01 57 01 ‖ backup_fee_signer_pk ‖ fee_account_pk)`.
3. `create.ops`: `AddRule(Default, "manatee#01", None, [passkey], {})`, `AddRule(Default, "recovery", None, [recovery 1], {})`, `Call(index, "register", [Bytes(lookup_pk), Address(account), Bytes(signature)])` (section 7). `constructor_args` is `[Vec<Op>]`. The deploy signature is not in the file: it covers the account Wasm hash, which depends on the build.
4. Each call is `batch(ops, keeper)` on the account with one invocation and no sub-invocations; `context_rule_ids = [keeper]`; nonce = the call's position (1…10), where a wallet would pick a random one (section 10); `signature_expiration_ledger = 1000`. Call 8 is signed with nonce 8 and its entry then carries nonce 1008 (`signed_nonce` vs `nonce`). Calls 11 and 12 use credentials `ADDRESS_V2`; call 13 is signed as `ADDRESS` and its entry is then relabelled `ADDRESS_V2` (`signed_credential_type` vs `credential_type`). Nonces continue 11, 12, 13.
5. Passkey assertion over `challenge = digest`: authenticator data = `SHA-256("app.manateewallet.com") ‖ 1d (UP|UV|BE|BS) ‖ 00000000`; `clientDataJSON` = `{"type":"webauthn.get","challenge":"<base64url(digest), no padding>","origin":"https://app.manateewallet.com","crossOrigin":false}` with no white space; ECDSA nonce by RFC 6979 (HMAC-SHA-256), then low `s`.
6. ML-DSA signatures: deterministic (`rnd` = 32 zero bytes), context as in section 6, `sig_data = pk ‖ signature`.
7. `rules_after`: rule ids count up from 0 and are never reused. A signer's id is global: the first time an identical `Signer` (same XDR) is added it gets the next signer id, adding it again to another rule reuses that id, and the id is freed (never reused) when the last rule holding it is removed. `result_xdr_hex` is the `Vec<Val>` that `batch` returns: `u32` rule id for `AddRule`, void for `RemoveRule` and the `register` call.

## pairing.json

Section 14 with the account of `contracts.json`, pairing nonce `50 51 … 5f`, testnet, RP ID `testnet.manateewallet.com` and origin `https://testnet.manateewallet.com`. The new passkey: P-256 scalar `08` × 32, credential id `d2` × 16, PRF output `20 21 … 3f` (its fee key, index 0, and its hardening key, whose SHA-256 is the request's `hardening_hash`, both with the account's contract id); assertion as in step 5 above, with that RP ID and origin. Each invalid request changes one thing and must fail exactly one check; `problems` names it as `packages/core` reports it: `format`, `version`, `algorithm` (an unknown `alg`; a request in the older layout without `alg` gives it too, its key's first byte `04` read as `alg`), `truncated`, `trailing-bytes`, `credential-id-length`, `public-key`, `fee-key` (check 1, which stops there); `type`, `challenge`, `origin`, `cross-origin` (`crossOrigin` other than `false`, or a `topOrigin`) (check 2); `rp-id-hash`, `user-present`, `user-verified` (check 3); `high-s`, `signature` (check 4); `client-data-too-long`, `authenticator-data-too-short`, `backup-state` (check 5, no vector uses them); `client-data-json` when the client data is not a JSON object, holds an escape sequence or repeats a top-level key (check 2). A fee key is valid when its 32 bytes decode to a point by RFC 8032 section 5.1.3 (canonical `y`, a square root exists) and the point is not of small order.

## ml-dsa-passkey.json

Passkeys whose own key is ML-DSA (sections 5, 10, 11 and 14), in the world of `contracts.json` with two more contracts: the ML-DSA passkey verifier `66` × 32 and the key registry `77` × 32 (as contract ids; the integration world keeps `55` × 32 for the threshold-policy fixture). A software passkey's key pair is `ML-DSA.KeyGen_internal(seed)` of its parameter set, and its assertion is `authenticator_data = SHA-256(rp_id) || flags || 00000000` with `client_data` as in step 5 above; the signature is pure ML-DSA with an **empty** context (not the wallet's) over `authenticator_data || SHA-256(client_data)`, deterministic (`rnd` = 32 zero bytes). The first passkey: ML-DSA-87, seed `08` × 32, credential id `d1` × 20, PRF output `40 41 … 5f`; the second: ML-DSA-44, seed `09` × 32, credential id `d2` × 20, PRF output `60 61 … 7f`. Each fee key is that of section 3 with the account's contract id. The wallet is created with recovery code 1 of `contracts.json`; its constructor registers the first key (`register` returns the key's SHA-256, `Bytes(32)`) before rule 0. The one call registers the second key and adds its rule, signed through rule 0. `add_request` is the add request of an ML-DSA-65 passkey (seed `0c` × 32, credential id `d3` × 16, PRF output `80 81 … 9f`), for the pairing code of `pairing.json` and with its RP ID and origin, that passes every check.

## Vector files

All files share the header fields `format`, `format_version`, `spec`, `generator`, `conventions`, `description`. Byte strings are lower-case hex in fields ending in `_hex`; non-ASCII text is written as JSON `\u` escapes. Regenerate with `npm run vectors` in `packages/core`, and `account-reads.json` with `make vectors` in `contracts/`; the tests fail if the committed files differ.

| File | Contents |
|---|---|
| `recovery-code.json` | `cases`: input, normalised text, entropy, `seed64`, each derived seed, public keys, `sha256` of the ML-DSA public and secret keys, `G…` address of the backup fee signer, a recovery `key_data`. `invalid`: inputs with the expected word count, unknown positions and problems |
| `passkey.json` | PRF output and contract id → hardening and fee `info`, seeds, keys, hardening `key_data`, fee `G…` address |
| `encodings.json` | `user.id` and P-256 `key_data` (valid and invalid), invalid ML-DSA `key_data` |
| `messages.json` | the section 6 ML-DSA signature, section 7 registrations, section 8 deploy messages and signatures with the resulting account per network |
| `contracts.json` | a wallet created and changed through the contracts (above), for replay against their Wasm |
| `pairing.json` | a pairing code, a P-256 passkey's valid add request and twenty-one invalid ones (section 14) |
| `ml-dsa-passkey.json` | ML-DSA passkey `key_data` per parameter set and refused layouts, one `sig_data`, an ML-DSA-65 passkey's add request, and a wallet whose first passkey is ML-DSA-87, created and changed once through the contracts, for replay against their Wasm |
| `account-reads.json` | produced by `contracts/` from the real account: `get_context_rules` pages and the rules and kinds they must decode to |

Inputs that the spec does not fix (example contract ids, PRF outputs, constructor arguments, the P-256 key) are arbitrary and given in the files. Constructor arguments are listed with their type, value and `SCVal` XDR.
