# Manatee Wallet data formats

Status: **draft v1**. Everything here can still change until the mainnet launch. After it these formats are frozen: a change then means a new version next to the old one, never an edit.

Notation: `a || b` is byte concatenation. Lengths in parentheses are in bytes. Strings in quotes are their ASCII bytes with no terminator. `XDR(x)` is the Stellar XDR encoding of the `ScVal` `x`. `Address(c)` is the `ScVal` of type address. `contract_id` is the 32-byte id of the wallet's smart-account contract.

Sections 1 to 8 are what a wallet derives and signs. Sections 9 to 13 are the contracts' interfaces: what a wallet sends to them and reads back. Section 14 is what two devices exchange to add a passkey, section 15 how a long text travels by QR code, and section 16 how saved addresses move between devices. Test vectors are in `spec/vectors/`, and `spec/derivation.md` says how to reproduce them.

## 1. Recovery code

- 24 words from the English BIP-39 word list (256 bits of entropy and an 8-bit checksum).
- Normalise input before validating it: Unicode NFKD, lower case, every run of white space collapsed to one ASCII space, leading and trailing white space removed.
- `seed64 = PBKDF2-HMAC-SHA512(password = normalised words, salt = "mnemonic", iterations = 2048, length = 64)`. This is the standard BIP-39 seed with an empty passphrase.

The recovery code is not a wallet mnemonic. The keys below are not on any SEP-5 or BIP-44 path.

## 2. Keys derived from the recovery code

All use HKDF-SHA-512 (RFC 5869) with `ikm = seed64`, an empty salt and a 32-byte output. The output is used as a seed.

| Key | `info` | Seed for | Used as |
|---|---|---|---|
| Recovery signing key | `"manatee-wallet/recovery/ml-dsa-87/v1"` | ML-DSA-87, FIPS 204 `KeyGen_internal` | a signer on the smart account |
| Lookup key | `"manatee-wallet/recovery/index-ed25519/v1"` | Ed25519, RFC 8032 | the key of the recovery index entry |
| Backup fee signer | `"manatee-wallet/recovery/fee-signer-ed25519/v1"` | Ed25519, RFC 8032 | a signer on the Relay account |

Only the hash of the recovery signing key's public key is on chain (section 5); the key itself travels only in `sig_data` (section 6). A wallet keeps it to itself until the code signs a real transaction: it checks a new code's keys locally, each signing a message and verifying it, not with a signature the network sees.

## 3. Keys derived from a passkey

`prf` is the 32-byte output of the WebAuthn PRF extension for the input (`eval.first`) `"manatee-wallet/prf/v1"`, evaluated with user verification. Every passkey has a fee key; only a P-256 passkey can have a hardening key.

Both use HKDF-SHA-512 with `ikm = prf`, an empty salt and a 32-byte output.

| Key | `info` | Seed for | Used as |
|---|---|---|---|
| Hardening key | `"manatee-wallet/hardening/ml-dsa-87/v1" \|\| contract_id` | ML-DSA-87 | the second signer of a P-256 passkey with post-quantum protection |
| Fee key | `"manatee-wallet/fee/ed25519/v1" \|\| contract_id \|\| index(1)` | Ed25519 | a signer on the Relay account |

`index` is `0x00`. The Relay account's address is the fee key public key of the wallet's first passkey.

## 4. Passkey `user.id`

`0x01 || contract_id(32) || random(8)`, 41 bytes. The first byte is the layout version.

## 5. Signer `key_data` on the smart account

**P-256 passkey** (verifier: OpenZeppelin WebAuthn verifier)

`public_key(65) || fee_pk(32) || credential_id(1..159)`

`public_key` is the uncompressed SEC1 point. `fee_pk` is this passkey's fee key public key. The verifier reads only the first 65 bytes, both when verifying and when comparing keys for duplicates (checked against the deployed verifier, see section 12).

**Raw ML-DSA key** (verifier: Manatee ML-DSA verifier)

`sha256(ml_dsa_public_key)(32) || 0x01 || param(1) || role(1) || extra`

| Field | Values |
|---|---|
| `0x01` | layout version |
| `param` | `0x2C` ML-DSA-44, `0x41` ML-DSA-65, `0x57` ML-DSA-87 |
| `role` | `0x01` recovery code, `0x02` hardening |
| `extra` | for a recovery code: `backup_fee_signer_pk(32) \|\| fee_account_pk(32)`. For hardening: empty |

The verifier reads only the first 32 bytes, both when verifying and when comparing keys for duplicates. It does not look at `param`, `role` or `extra`: they describe the key to wallets, and nothing on chain holds a key to them. A rule is as strong as the key its hash belongs to, whatever `param` says. A wallet can vouch for a rule's parameter set only where it holds the key itself: its own hardening key, or a recovery code it has just been given.

**ML-DSA passkey**, a passkey whose own key is ML-DSA (COSE algorithm -48, -49 or -50, RFC 9964) (verifier: Manatee ML-DSA passkey verifier)

`sha256(ml_dsa_public_key)(32) || 0x01 || param(1) || 0x03 || fee_pk(32) || credential_id(1..189)`

68 to 256 bytes. `param` as above, and here it is enforced: the verifier refuses a public key or signature of another parameter set. `0x03` is the role "passkey". `fee_pk` and `credential_id` are as for a P-256 passkey; the verifier does not read them. It compares keys for duplicates by the first 32 bytes. The public key is too large for `key_data`: it comes with each signature (section 10), and is kept in the key registry (section 11) for devices that do not have it.

The key is the COSE key's `pub` (label -1): the raw ML-DSA public key, 1312, 1952 or 2592 bytes. The COSE key has kty 7 (AKP) and the algorithm; `getPublicKey()` returns the same bytes behind a 22-byte SPKI prefix.

## 6. ML-DSA signatures

- Message: the 32-byte authorisation digest of section 10.
- Context: `"manatee-wallet/v1"`. A signature made with any other context, including the empty one, is rejected.
- Pure ML-DSA (FIPS 204 `ML-DSA.Sign`), hedged or deterministic: both verify the same.
- `sig_data = public_key || signature`. The total length selects the parameter set:

| Parameter set | `public_key` | `signature` | `sig_data` |
|---|---|---|---|
| ML-DSA-44 | 1312 | 2420 | 3732 |
| ML-DSA-65 | 1952 | 3309 | 5261 |
| ML-DSA-87 | 2592 | 4627 | 7219 |

The verifier checks that `sha256(public_key)` equals the first 32 bytes of `key_data`, then verifies the signature. Any other length of `sig_data` is rejected.

A signature that does not verify stops the transaction inside the network's ML-DSA function. It does not come back as the account's `ExternalVerificationFailed` (3003), as a bad P-256 signature does. Malformed input is reported as 4100 to 4102 (section 13). A client treats all of these the same way.

## 7. Recovery index registration

```
message   = SHA-256( "manatee-wallet/recovery-index/v1" || XDR(Address(index contract)) || XDR(Address(account)) )
signature = Ed25519.sign(lookup key, message)

register(lookup key's public key, account, signature)          the recovery index, section 11
```

## 8. Creating an account through the deployer

An Ed25519 key pair is generated in the browser and used once.

```
salt      = ephemeral_pk
message   = SHA-256( "manatee-wallet/deploy/v1"
                     || XDR(Address(deployer contract))
                     || ephemeral_pk(32)
                     || wasm_hash(32)
                     || SHA-256( XDR(Vec(constructor arguments)) ) )
signature = Ed25519.sign(ephemeral key, message)

deploy(wasm_hash, ephemeral_pk, constructor_args, signature)    the deployer, section 11
```

The account's address is the contract id derived from the network, the deployer contract's address and `salt`, as for any contract created by another contract.

## 9. The account

Contract values below are written as the `ScVal` they encode to. An enum value is an `ScVec` whose first element is the variant's name as a symbol, followed by its fields. A struct is an `ScMap` keyed by field name as a symbol, sorted by key. `Option` is the value or void.

**Types from OpenZeppelin `stellar-accounts` 0.8.0**

| Type | Encoding |
|---|---|
| `Signer` | `["External", Address(verifier), Bytes(key_data)]` or `["Delegated", Address]`. The wallet uses `External` only |
| `ContextRuleType` | `["Default"]`, `["CallContract", Address]`, `["CreateContract", Bytes(32)]` or `["CreateContractExternalRef", Address, String]` |
| `ContextRule` | `{context_type, id: u32, name: String, policies: Vec<Address>, policy_ids: Vec<u32>, signer_ids: Vec<u32>, signers: Vec<Signer>, valid_until: Option<u32>}` |

**Operations**

| `Op` | Fields | Result |
|---|---|---|
| `AddRule` | `ContextRuleType`, name `String` (at most 20 bytes), expiry ledger `Option<u32>`, `Vec<Signer>`, policies `Map<Address, Val>` (policy to install parameter) | the new rule's id, `u32` |
| `RemoveRule` | rule id `u32` | void |
| `AddSigner` | rule id `u32`, `Signer` | the signer's id, `u32` |
| `RemoveSigner` | rule id `u32`, signer id `u32` | void |
| `AddPolicies` | rule id `u32`, policies `Map<Address, Val>` | their ids, `Vec<u32>`, in the map's order. The rule must exist, also when the map is empty |
| `RemovePolicy` | rule id `u32`, policy id `u32` | void |
| `RenameRule` | rule id `u32`, name `String` | void |
| `SetValidUntil` | rule id `u32`, expiry ledger `Option<u32>` | void |
| `Call` | contract `Address`, function `Symbol`, arguments `Vec<Val>` | what the function returned |
| `Upgrade` | code hash `Bytes(32)` | void |

Example: `["RemoveRule", U32(1)]`.

**Functions**

```
__constructor(ops: Vec<Op>)
batch(ops: Vec<Op>, keeper_rule_id: u32) -> Vec<Val>          one result per operation
get_context_rules(start_id: u32, limit: u32) -> RulePage
get_context_rule(context_rule_id: u32) -> ContextRule
get_context_rules_count() -> u32
get_signer_id(signer: Signer) -> u32
get_policy_id(policy: Address) -> u32
auth_digest(preimage: AuthDigestPreimage) -> Bytes(32)
version() -> u32                                              1
```

`RulePage` is `{end_id: u32, next_id: u32, rules: Vec<ContextRule>}`. One call looks at the rule ids `start_id .. start_id + limit`, with `limit` brought into 1..=32. To read every rule, start at 0 and continue from `next_id` until it equals `end_id`. Rule ids are never reused.

**Rules for `batch`**

- At most 32 operations. They run in order; if one fails, none takes effect.
- It needs the account's authorisation, given through the rule `keeper_rule_id`: the rule chosen for the call in section 10 must be that rule.
- The keeper must be a `Default` rule without expiry. The operations may rename it, and may not remove it or change its signers, policies or expiry.
- The authorisation entry must hold this one call and nothing else: no other invocation above, below or beside it.
- `Call` may not target the account. The called contract sees the account as its direct caller; contracts it calls in turn get no authorisation from the account, and it cannot call back into the account.
- `Call` may not target a policy of the keeper, whatever the call is about: the account cannot tell, and a policy takes orders from the account. To change what a policy holds for a rule, sign with a rule that does not carry that policy, or replace the rule.
- `Upgrade` replaces the account's code. The rest of the batch still runs the old code; the new code answers the next call to the account, and none can arrive before the batch has finished.
- When the operations have run, the account compares the keeper with what it was, apart from its name, and fails the batch if it is gone or differs.

The constructor runs the same operations without a keeper, refuses `Upgrade`, and requires that a `Default` rule without expiry exists afterwards. That is a check of shape: whether anyone can sign with the rule is for whoever creates the account to check, as the wallet does with a signed empty batch.

**What the keeper does not cover**

The rule protects the account's own data against a change that costs it the key making the change. It does not make a rule indestructible:

- A policy keeps what it knows about a rule in its own contract. A rule cannot call one of its own policies directly: to authorise the call the account asks the policy, and the host does not enter a contract that is already running. A batch cannot either. But a rule can authorise another contract to make that call for the account, and a policy may stop approving for reasons of its own. The same holds for a verifier that keeps state.
- `Upgrade` installs whatever code it is given.

**Lifetimes**

Every authorisation the account gives extends the lifetime of its own instance entry to 30 days once it is below 29, and the library does the same for the entries it reads: the rule, its signers and its policies. Nothing else is extended: not the rules that did not sign, not the entries that map a signer to its id, and not the account's code, which every account shares (section 12). An entry past its lifetime is archived, and comes back with the next transaction that needs it, which pays for it.

**Rules the wallet creates**

| Key | Rule |
|---|---|
| P-256 passkey | `Default`, no expiry, no policy, one signer: the passkey (section 5) on the P-256 passkey verifier |
| P-256 passkey with post-quantum protection | the same with a second signer: its hardening key (section 5, role `0x02`) on the ML-DSA verifier. Both must sign. The two signers may be stored in either order |
| Recovery code | `Default`, no expiry, no policy, one signer: the recovery signing key (section 5, role `0x01`) on the ML-DSA verifier. Named `recovery` |
| ML-DSA passkey | `Default`, no expiry, no policy, one signer: the passkey (section 5, role `0x03`) on the ML-DSA passkey verifier. ML-DSA-44, 65 or 87; its public key is in the key registry (section 11). It has no hardening key |

A rule of any other shape is shown as a custom rule and not treated as one of these: another parameter set than ML-DSA-87 for a hardening key or a recovery code, a second signer beside an ML-DSA passkey, a policy, an expiry, another context type, another verifier, or `key_data` that does not follow section 5 exactly. Names do not decide: a renamed recovery rule is still a recovery rule. A wallet that holds a custom rule cannot state its overall protection level.

## 10. Authorising a call

The account's signature in a Soroban authorisation entry is an `AuthPayload`:

```
AuthPayload        = {context_rule_ids: Vec<u32>, signers: Map<Signer, Bytes>}
AuthDigestPreimage = {account: Address, context_rule_ids: Vec<u32>, signature_payload: Bytes(32)}

signature_payload  = SHA-256( XDR( HashIdPreimage ) )        see below
digest             = SHA-256( XDR( AuthDigestPreimage ) )
```

- `signature_payload` is the standard Soroban payload of the entry. Its preimage is an XDR `HashIdPreimage`, not an `ScVal`, and depends on the entry's credential type:

  | Credentials | `HashIdPreimage` |
  |---|---|
  | `SOROBAN_CREDENTIALS_ADDRESS` (1) | `SorobanAuthorization { network_id, nonce, signature_expiration_ledger, invocation }` |
  | `SOROBAN_CREDENTIALS_ADDRESS_V2` (2) | `SorobanAuthorizationWithAddress { network_id, nonce, signature_expiration_ledger, address, invocation }` |

  A wallet signs the entry simulation gave it, keeping its credential type. The account accepts both. On 2026-12-06 the RPC returned the first type. A wallet refuses `SOROBAN_CREDENTIALS_ADDRESS_WITH_DELEGATES` (3): the rules it creates have no delegated signers.
- A wallet replaces the entry's `nonce` with a random one of its own, from 0 to 2^63 − 1, before it signs. A nonce the RPC chose could be one already used, and the call would then fail.
- `context_rule_ids` has one rule id per invocation in the entry's tree, in pre-order: the root, then each sub-invocation with its own sub-invocations.
- Every signer of every chosen rule signs `digest`; `signers` maps each to its `sig_data`. A rule without a policy needs all of its signers. A signer that belongs to none of the chosen rules makes the entry invalid.
- Map entries are sorted by key, as Soroban requires. For `signers`, the keys are `Signer` values: they compare by variant name, then by verifier address, then by `key_data`.

**P-256 passkey `sig_data`**

The WebAuthn challenge is `digest`. `sig_data` is the XDR of the `ScVal`

```
{authenticator_data: Bytes, client_data: Bytes, signature: Bytes(64)}
```

where `client_data` is the `clientDataJSON` exactly as the browser returned it, and `signature` is `r || s` (32 bytes each, big-endian) with `s` in the lower half of the curve order. Browsers return a DER signature whose `s` may be in the upper half: convert it, and replace `s` by `n - s` when `s > n/2`.

The verifier requires: `type` is `webauthn.get`; `challenge` is the unpadded base64url of `digest`; `client_data` is at most 1024 bytes; `authenticator_data` is at least 37 bytes; the user-present and user-verified flags are set; the backup-state flag is not set without the backup-eligible flag. It does not check the origin or the RP ID. Whoever accepts a new passkey for an account must check those.

**ML-DSA passkey `sig_data`**

The WebAuthn challenge is `digest`, as above. `sig_data` is the XDR of the `ScVal`

```
{authenticator_data: Bytes, client_data: Bytes, public_key: Bytes, signature: Bytes}
```

`public_key` is the raw key whose hash is in `key_data`; `signature` is what the authenticator returned: pure ML-DSA with an empty context over `authenticator_data || SHA-256(client_data)` (2420, 3309 or 4627 bytes). The verifier makes the same WebAuthn checks as the P-256 passkey verifier above, in the same order, and likewise does not check the origin or the RP ID. Then it checks that the key and the signature have the lengths of the parameter set in `key_data` and that the key hashes to the first 32 bytes of `key_data`, and verifies the signature.

**Raw ML-DSA `sig_data`**: section 6.

## 11. Recovery index, deployer and key registry

```
RecoveryIndex
  register(lookup_key: Bytes(32), account: Address, signature: Bytes(64))
  get(lookup_key: Bytes(32)) -> Option<Address>
  registration_digest(account: Address) -> Bytes(32)                         the message of section 7

Deployer
  deploy(wasm_hash: Bytes(32), ephemeral_key: Bytes(32), constructor_args: Vec<Val>, signature: Bytes(64)) -> Address
  address_of(ephemeral_key: Bytes(32)) -> Address
  deployment_digest(wasm_hash: Bytes(32), ephemeral_key: Bytes(32), constructor_args: Vec<Val>) -> Bytes(32)   the message of section 8

KeyRegistry
  register(public_key: Bytes) -> Bytes(32)                                    1 to 4096 bytes; returns SHA-256(public_key)
  get(hash: Bytes(32)) -> Option<Bytes>
```

None of the three needs anyone's authorisation: for the index and the deployer the signatures are the authorisation, and the key registry needs none.

**Recovery index**

- A record is the persistent entry `["Record", Bytes(32)]` of the index contract, keyed by the lookup key.
- A lookup key is registered once. Registering the same pair again succeeds and keeps the record. Registering it for another account fails.
- A record says where to look, and proves nothing. Whoever finds an account through the index checks that the account really has a recovery rule for the recovery code's signing key (section 9) before using it, and treats a record that fails this as no record.
- Every registration, the first or a repeated one, gives the record the longest lifetime the network allows (180 days on mainnet in December 2026). After that it is archived unless somebody extends it. An archived record can still be read through RPC `getLedgerEntries`, and still counts as registered.
- A wallet registers its recovery code in the same transaction that creates the account or replaces the recovery code, with a `Call` operation: `["Call", Address(index), "register", [lookup_key, Address(account), signature]]`.

**Deployer**

- For an account, `constructor_args` is one element: the `Vec<Op>` of section 9.

**Key registry**

- The key registry stores a key under its SHA-256 hash: persistent entry `["Key", Bytes(32)]` of the registry contract. A hash can hold only the bytes that hash to it, so nobody needs permission. Registering the same bytes again changes nothing. Nothing is replaced or removed.
- A wallet registers an ML-DSA passkey's key in the same transaction that adds its rule, or in the constructor that creates the account with it, with a `Call` operation before the `AddRule`: `["Call", Address(registry), "register", [Bytes(public_key)]]`. Both come from the same key. The wallet checks the passkey's signature with that key before, and reads back the rule and the registry entry after.
- An entry lives as long as the network gives a new entry (120 days on mainnet in December 2026). Anyone can extend it or restore it. An archived entry can still be read through RPC `getLedgerEntries`. A device that reads a key checks its hash against `key_data` before using it.

## 12. Contracts on the network

| Contract | Mainnet | Testnet | Wasm hash |
|---|---|---|---|
| P-256 passkey verifier | `CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR` | `CCEZKI36QYEIMICPD25KOMEEUSSBAKKGOWBMIFPJR5T7N2SEMKJWVSP6` | `e63a030d0f1a1481e36059a4837c433083b33e704c1f9625b7314795b6d72b76` |
| ML-DSA verifier | `CA53SESKTNBJ67RVSGGSJNMOBY6NEC76UNGY24QTVDNTBBFCEN6ANNGW` | `CANJ3PIMAOBUEIJRQN7FZ2MHUISKQH7PDXHU4L5HLRMK6HSUSFTB6J43` | `041be009d865a6e1358c3b59d48e50348e6684d514b9e60aef4a544101c5249b` |
| Recovery index | `CCX4GI3XCJK6MR75N7HD457WFAOYGQMCJRMB7UAAJAB4J43GEQ7DUMXV` | `CDCA74NISUZGOOJVJFCCPZKHYIJIBLEPCPR47L65TCVY7FP3IWPSPHTV` | `67a29563e56277be70d9ed7244854c6468f4cfe45758cc11a7732def010653ed` |
| Deployer | `CDRZZ3Y5QBMIQ73FBYW6KDWDNDR2LHBGFHTGSEVH5LT4GG4EG4GFMRHS` | `CBHLYH5P7KHG5JON6ZH7GBYKAZADYYNXMRJTO4REZG52B2KQVFWQVH7F` | `29b5da8ca0c9c714551b87eb9999c1994581cccaa5cd93296c44bd72f751d849` |
| ML-DSA passkey verifier | `CCO6JMCVONWS75KUR7YMPXR6E2FTJ6U3K6ZPYHSFTKO3YXWLNQTCEAHO` | `CAP46I65PW7MTSFCKQ2XEJ6OICNLNENVUT4MVYBK7PXAW3S7FYHVIKL5` | `92e0f73bbfbeda176b1761546bf7445d4db0074576007a8fd2f69adf33f94fe7` |
| Key registry | `CAHBONSOCIRHQQIUNXOSBUEKDSF555ZJKYUHBVDA65XOBSJHXXSYACH7` | `CC4FRXNJVANG545E5PH7SACIT6R2EPLGH645GBBDC6X72YVEBLZ3UPIZ` | `c162832ee95b96883cada58c791570832b1182e3c8f77a47bddd768a75d0d675` |
| Account code | uploaded | uploaded | `6281ecdb2805f07891e261190609dc3768660a9eda4c6d7cf5518d4545ef7646` |

On mainnet the P-256 passkey verifier is the instance OpenZeppelin deployed. On testnet it is our own copy of the same code: testnet is reset now and then, and a copy of our own comes back with the rest. That code was checked on 2026-12-06: three functions (`verify`, `canonicalize_key`, `batch_canonicalize_key`) and no way to upgrade it.

The mainnet contracts were deployed on 2026-12-07, paid by `GAYXVRJR…GBHK`, generation 1; the record is `contracts/deployments/mainnet.json`. The testnet contracts were deployed on 2026-12-07, paid by `GDUHSM6A…4RSN`, generation 1; the record is `contracts/deployments/testnet.json`. Building the contracts in this repository gives the Wasm hashes in the table above. Their addresses follow from that account and a fixed salt per contract (`contracts/scripts/deploy.sh`), so after a testnet reset the same command brings them back at the same addresses.

**Keeping them alive**

Nothing extends these by itself, and every wallet needs them (the last two only wallets with ML-DSA passkeys). An entry lives 180 days at most. The network charges rent for code by the size it takes in memory, far more than the file:

| Code | File, bytes | Charged as, bytes | XLM a year | XLM to restore |
|---|---|---|---|---|
| Account | 44,603 | 781,670 | 132.1 | 43.4 |
| P-256 passkey verifier | 12,105 | 302,262 | 51.1 | 16.8 |
| ML-DSA verifier | 2,776 | 59,027 | 10.0 | 3.3 |
| Recovery index | 2,493 | 62,275 | 10.5 | 3.5 |
| Deployer | 2,271 | 47,254 | 8.0 | 2.6 |
| ML-DSA passkey verifier | 11,819 | 295,573 | 49.9 | 16.4 |
| Key registry | 1,357 | 42,972 | 7.3 | 2.4 |

These are at mainnet's rent of December 2026, the network's minimum; it rises with the size of the network's state, tenfold if that grows from 1.8 GB to 3 GB. A wallet refuses a transaction that would restore archived contract code, any of the above, and stops before anything is signed: restoring shared code would be paying for every wallet. What needs that code stops until somebody restores it. Nothing is lost, and anyone can pay. `contracts/scripts/renew.sh` shows the lifetimes, extends them and restores what is archived; it has to run every few months for as long as wallets exist.

## 13. Error codes

| Code | Contract | Meaning |
|---|---|---|
| 3000 to 3018 | account | OpenZeppelin `SmartAccountError` (3001 is not used) |
| 3110 to 3119 | P-256 passkey verifier | OpenZeppelin `WebAuthnError` |
| 4000 | account | more than 32 operations |
| 4001 | account | the keeper is not a `Default` rule without expiry |
| 4002 | account | the batch was signed with a rule other than its keeper |
| 4003 | account | an operation would remove the keeper or change its signers, policies or expiry |
| 4004 | account | the keeper is gone or not the same after the batch |
| 4005 | account | a call to the account was authorised together with other calls |
| 4006 | account | the account was asked to authorise a call to itself that is not `batch(ops, keeper_rule_id)` |
| 4007 | account | a `Call` targets the account |
| 4008 | account | the constructor left no `Default` rule without expiry |
| 4009 | account | `Upgrade` in the constructor |
| 4010 | account | a `Call` targets a policy of the keeper |
| 4100 | ML-DSA verifier | `key_data` shorter than 32 bytes |
| 4101 | ML-DSA verifier | `sig_data` is not `public_key \|\| signature` of one parameter set |
| 4102 | ML-DSA verifier | the public key does not match `key_data` |
| 4300 | recovery index | the lookup key is registered for another account |
| 4400 | ML-DSA passkey verifier | `key_data` is not laid out as section 5 says |
| 4401 | ML-DSA passkey verifier | `sig_data` is not the structure of section 10, or its key or signature has the wrong length for `param` |
| 4402 | ML-DSA passkey verifier | the public key does not match `key_data` |
| 4403 | ML-DSA passkey verifier | the signed hash is not 32 bytes |
| 4404 to 4411 | ML-DSA passkey verifier | the WebAuthn checks of section 10, in this order: client data too long, not JSON, wrong `type`, wrong `challenge`, authenticator data too short, user not present, user not verified, backup state without backup eligibility |
| 4500 | key registry | the key is empty or longer than 4096 bytes |

An error raised while the account authorises a call (4001, 4002, 4005, 4006, the 3000 range, and every verifier's errors) does not reach the caller: the host reports a generic authorisation failure. To see the code, simulate with the signed entry and read the diagnostic events.

## 14. Adding a passkey from another device

Two texts travel between the devices, by QR code or copy and paste. Neither holds a secret. `base64url` is unpadded and read strictly: padding, the standard alphabet and stray bits in the last character are errors.

Passkeys belong to one site per network:

| Network | RP ID | Origin |
|---|---|---|
| Mainnet | `app.manateewallet.com` | `https://app.manateewallet.com` |
| Testnet | `testnet.manateewallet.com` | `https://testnet.manateewallet.com` |

**Pairing code**, shown by a device that is signed in:

```
pairing = network_id(32) || contract_id(32) || nonce(16)
text    = "MANATEE-PAIR-1." || base64url(pairing)
```

`network_id` is the SHA-256 of the network passphrase. `nonce` is random. The device that made a pairing code accepts one add request for it, within 10 minutes, and only while it still shows the code.

**Add request**, shown by the new device after it created a passkey for the account in the pairing code (`user.id` of section 4, fee key of section 3) and made one assertion with it. There is one layout for every kind of passkey:

```
key       = alg(1) || public_key || hardening_hash || fee_pk(32)
challenge = SHA-256( "manatee-wallet/add-request/v1" || pairing(80) || key || credential_id )
request   = 0x01 || key
            || len(1) || credential_id
            || len(2) || authenticator_data
            || len(2) || client_data
            || signature
text      = "MANATEE-ADD-1." || base64url(request)
```

Lengths are big-endian. `0x01` is the layout version. `alg` is the passkey's algorithm and fixes the lengths of the fields that vary:

| `alg` | Passkey | `public_key` | `hardening_hash` | `credential_id` | `signature` |
|---|---|---|---|---|---|
| `0x01` | P-256 | 65 | 32 | 1..159 | 64 |
| `0x2C` | ML-DSA-44 | 1312 | 0 | 1..189 | 2420 |
| `0x41` | ML-DSA-65 | 1952 | 0 | 1..189 | 3309 |
| `0x57` | ML-DSA-87 | 2592 | 0 | 1..189 | 4627 |

`hardening_hash` is the SHA-256 of the public key of the passkey's hardening key (section 3): the first 32 bytes of that signer's `key_data` (section 5). Only a P-256 passkey has one, and its request always carries it: the signed-in device adds the passkey with post-quantum protection on, as a rule with both signers. A P-256 passkey without protection cannot be asked for.

`challenge` is the WebAuthn challenge of the assertion, made with user verification. `signature` is as in section 10: `r || s` with a low `s` for P-256, what the authenticator returned for ML-DSA.

Before it adds the passkey to the account, the signed-in device checks all of:

1. The request decodes exactly: the layout version, a known `alg`, no bytes left over, a credential id of an allowed length, a P-256 public key on the curve (an ML-DSA one is only checked for its length), a fee key that is a valid Ed25519 public key (the canonical encoding of a point, RFC 8032 section 5.1.3, not of small order).
2. `client_data` is a JSON object, with no escape sequences and no repeated top-level key, that has `type` `webauthn.get`, the `challenge` computed from its own pairing code and the request's fields, the wallet's origin for this network, `crossOrigin` absent or `false`, and no `topOrigin`.
3. `authenticator_data` starts with the SHA-256 of the wallet's RP ID and has the user-present and user-verified flags.
4. The signature verifies for `public_key` over `authenticator_data || SHA-256(client_data)`: for P-256 with a low `s`, for ML-DSA as pure ML-DSA with an empty context.
5. The assertion meets everything else the passkey's verifier will require of it later (section 10): `client_data` of at most 1024 bytes, `authenticator_data` of at least 37, no backup-state flag without the backup-eligible flag. A passkey that passes here must be able to sign afterwards.

A changed nonce, network, hardening hash, fee key or credential id all show as a wrong challenge: the request does not say which. The contracts check none of this: a passkey made on another site, or swapped on the way, is kept out here or not at all. A new device refuses a pairing code for another network. That a pairing code is used once and within its 10 minutes is the signed-in device's own bookkeeping.

The signed-in device cannot check that the new device holds the key behind `hardening_hash`, only that the new passkey signed the hash. The new device makes sure of it: the PRF output of the assertion it sends must give the same fee key and hardening key as the request carries, or it shows no request. After the passkey is added it compares the hash on the account with its own.

With a P-256 passkey the text is usually 500 to 600 characters, which one QR code holds. With an ML-DSA passkey it is about 5,300 to 10,000 characters: it travels as a series of QR codes (section 15), or by copy and paste.

## 15. A text too long for one QR code

A long text is shown as a series of QR codes, one after another and over again, until the other device has read them all. The layout says nothing about what the text is: an add request (section 14) and a list of contacts (section 16) use it.

```
part = "MANATEE-PART-1." || check || "." || index || "." || total || "." || piece
```

| Field | Value |
|---|---|
| `check` | CRC-32 (IEEE 802.3, as in zip and PNG) of the whole text, 8 lowercase hex digits |
| `index` | 1 to `total`, decimal, no leading zeros |
| `total` | the number of parts, 2 to 100, decimal, no leading zeros |
| `piece` | 1 to 900 characters of the text; it may hold a `.` |

The text is printable ASCII without spaces (`0x21` to `0x7E`), so a character is a byte; other content is encoded first, for example in base64url. The pieces in order of `index`, joined, are the text. One text is at most 90,000 characters. With 900 characters a code at level L is version 22 at most; jsQR, which the wallet reads with where the browser has no reader of its own, cannot read version 23 at that level.

The reader collects parts in any order and ignores those it has. Parts belong together when `check` and `total` are the same; a part of another series starts the collection again. When it has all of them it joins them and compares `check`: if that differs, it drops them and starts again.

`check` finds mixed-up parts and reading errors. It protects against nobody: what the text says is checked as if it had been pasted, for an add request by section 14 and for contacts by section 16.

The wallet shows a text of up to 800 characters as one code, and a longer one in parts of up to 480 characters, or longer parts where 480 would take more than 100, each code at error correction level L and all of one size. It shows each for 200 ms, and changes the order on every round, so that a camera that keeps missing the same moment does not keep missing the same part. These are the wallet's choices, not part of the layout.

## 16. Contacts

Saved addresses stay on one device, in the browser's storage, and never go on the network: a name there would be public. They move to another device as a file or by QR code, both carrying the same JSON, in UTF-8:

```json
{
  "format": "manatee-contacts",
  "version": 1,
  "network": "Public Global Stellar Network ; September 2015",
  "contacts": [
    { "name": "Alice", "address": "GDXK…T2LM" },
    { "name": "My Binance", "address": "GABF…JNL6", "relay": true, "memo": "104472291" }
  ]
}
```

| Member | Value |
|---|---|
| `format` | `"manatee-contacts"` |
| `version` | `1` |
| `network` | the network passphrase |
| `contacts` | 0 to 200 contacts |
| `name` | 1 to 40 code points, without control characters (Unicode `Cc`) or white space at either end |
| `address` | a G, M, C or W address, in capitals, with a valid checksum |
| `relay` | optional, `true` or `false` (the default); `true` only for a G or M address. The payment goes through the Relay account, as a classic payment that can carry a memo |
| `memo` | optional, only with `relay` `true`: an ID memo, decimal digits without leading zeros below 2^64, or else a text memo of 1 to 28 UTF-8 bytes |

Two contacts are the same when their `address` and `memo` (absent counting as empty) are the same; a list holds each once. Members not named here are ignored, in the object and in each contact. Anything else that does not match, from the `format` to one contact, makes the whole list unreadable: a reader refuses it rather than take part of it. A wallet also refuses a list for another network.

```
file = JSON                                          named manatee-contacts.json
text = "MANATEE-CONTACTS-1." || base64url(JSON)      shown as a QR code, in parts by section 15 when long
```

`base64url` is read strictly, as in section 14. Nothing is signed or encrypted: anyone who sees the code or has the file can read the names and addresses, and a reader checks every address and memo as if it had been typed.

Importing, the wallet adds what it does not have and leaves what it has, names included: it never overwrites or deletes. A new contact whose name is already used for another address is pointed out, and is still added unless the person leaves it out. These are the wallet's choices, not part of the format. At 200 contacts the text is at most about 82,000 characters, within the 90,000 of section 15.

## 17. What the Relay account keeps

The spendable XLM the Relay account (the fee account) keeps is 2 XLM, unless the person chose another amount. The choice is a data entry of that account:

- Name: `app.manateewallet_com.fee_balance`, in the `app` namespace of [SEP-18](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0018.md).
- Value: whole XLM in ASCII digits: `5`, `10` or `20`.

Without the entry, or with any other value, the amount is 2 XLM. Choosing 2 XLM removes the entry. Every device reads the entry with the account, in one request, and moves only what is above the amount into the wallet. The entry locks 0.5 XLM. Any key that signs for the Relay account can change it.
