# @manatee/core API

Every export of `src/index.ts`, grouped by task. `test/api.test.ts` fails if this list and the exports differ. Bytes are `Uint8Array`; addresses are strkeys; 64-bit values are `bigint`. Errors are `ManateeError` with a `code`.

## Derive keys

- `generateRecoveryCode(): string` — 24 new words from 256 bits of `crypto.getRandomValues`.
- `normaliseRecoveryCode(input: string): string` — NFKD, lower case, white space collapsed and trimmed.
- `checkRecoveryCode(input: string): RecoveryCodeCheck` — validation with word count, unknown positions and problems; never throws.
- `isRecoveryCodeWord(word: string): boolean` — whether `word` is in the English BIP-39 list.
- `RECOVERY_CODE_WORDLIST: readonly string[]` — the English BIP-39 list.
- `recoveryCodeFromEntropy(entropy: Uint8Array): string` — 32 bytes to 24 words.
- `recoveryCodeToEntropy(input: string): Uint8Array` — 24 words to 32 bytes; throws `RecoveryCodeError`.
- `recoveryCodeToSeed64(input: string): Uint8Array` — the BIP-39 seed (section 1); throws `RecoveryCodeError`.
- `deriveRecoveryKeys(seed64: Uint8Array): RecoveryKeys` — the three keys of section 2.
- `selfCheckRecoveryCode(words: string): boolean` — derives the keys, has each sign `RECOVERY_SELF_CHECK_DIGEST` and verifies it locally (ML-DSA-87 with the context "manatee-wallet/v1"), wipes them. Use it instead of a signature the network sees: that would carry the ML-DSA public key.
- `selfCheckRecoveryKeys(keys: RecoveryKeys): boolean` — the same with keys already derived (not wiped).
- `RECOVERY_SELF_CHECK_DIGEST` — the fixed 32 bytes it signs.
- `deriveRecoverySigningSeed(seed64: Uint8Array): Uint8Array` — HKDF seed of the recovery signing key.
- `deriveRecoverySigningKeyPair(seed64: Uint8Array): MlDsaKeyPair` — ML-DSA-87 recovery signing key.
- `deriveLookupSeed(seed64: Uint8Array): Uint8Array` — HKDF seed of the lookup key.
- `deriveLookupKeyPair(seed64: Uint8Array): Ed25519KeyPair` — recovery index lookup key.
- `deriveBackupFeeSignerSeed(seed64: Uint8Array): Uint8Array` — HKDF seed of the backup fee signer.
- `deriveBackupFeeSignerKeyPair(seed64: Uint8Array): Ed25519KeyPair` — backup signer of the Relay account.
- `deriveHardeningSeed(prf: Uint8Array, contractId: Uint8Array): Uint8Array` — HKDF seed of the hardening key.
- `deriveHardeningKeyPair(prf: Uint8Array, contractId: Uint8Array): MlDsaKeyPair` — ML-DSA-87 hardening key.
- `deriveFeeSeed(prf: Uint8Array, contractId: Uint8Array, index?: number): Uint8Array` — HKDF seed of a fee key (index 0..255, default 0).
- `deriveFeeKeyPair(prf: Uint8Array, contractId: Uint8Array, index?: number): Ed25519KeyPair` — fee key.
- `hardeningInfo(contractId: Uint8Array): Uint8Array` — HKDF `info` of the hardening key.
- `feeInfo(contractId: Uint8Array, index?: number): Uint8Array` — HKDF `info` of a fee key.
- `hkdfSeed(ikm: Uint8Array, info: Uint8Array): Uint8Array` — HKDF-SHA-512, empty salt, 32 bytes.
- `ed25519KeyPairFromSeed(seed: Uint8Array): Ed25519KeyPair` — RFC 8032 key pair; copies the seed.
- `ed25519Sign(secretKey: Uint8Array, message: Uint8Array): Uint8Array` — 64-byte signature.
- `ed25519Verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean` — strict, as the network's `verify_strict`: canonical encodings, no small-order key or `R`. Never throws.
- `isStrictEd25519Point(bytes: Uint8Array): boolean` — a canonical Ed25519 point not of small order.
- `ed25519PublicKeyToAddress(publicKey: Uint8Array): string` — `G…` address.
- `mlDsaKeyPairFromSeed(seed: Uint8Array, param?: MlDsaParam): MlDsaKeyPair` — FIPS 204 `KeyGen_internal`, default ML-DSA-87.
- `mlDsaParamOfPublicKey(publicKey: Uint8Array): MlDsaParam` — parameter set from the key length.
- `mlDsaPublicKeyHash(publicKey: Uint8Array): Uint8Array` — `sha256(public_key)`.
- `mlDsaSignAuthDigest(secretKey: Uint8Array, digest: Uint8Array, options?: { deterministic?: boolean }): Uint8Array` — signature with the wallet context.
- `mlDsaVerifyAuthDigest(signature: Uint8Array, digest: Uint8Array, publicKey: Uint8Array): boolean` — verification with the wallet context.
- `mlDsaSigData(publicKey: Uint8Array, signature: Uint8Array): Uint8Array` — `public_key || signature` (section 6).
- `mlDsaAuthSigData(keyPair: MlDsaKeyPair, digest: Uint8Array, options?: { deterministic?: boolean }): Uint8Array` — signs and returns `sig_data`.
- `wipe(...buffers: (Uint8Array | undefined)[]): void` — zeroes buffers.
- `secureRandomBytes(count: number): Uint8Array` — bytes from `crypto.getRandomValues`.

## Passkey `user.id` and `key_data`

- `buildUserId(contractId: Uint8Array, random?: Uint8Array): Uint8Array` — `0x01 || contract_id || random(8)`.
- `parseUserId(userId: Uint8Array): UserId` — throws on another length or version.
- `buildPasskeyKeyData(fields: PasskeyKeyFields): Uint8Array` — a passkey's `key_data` by its key's algorithm: P-256 (key, fee key, credential id 1..159) or ML-DSA (key hash, 0x01, param, 0x03, fee key, credential id 1..189). Changed: `fields.publicKey` is a `PasskeyPublicKey`.
- `parsePasskeyKeyData(keyData: Uint8Array): P256PasskeyKeyData` — P-256 layout, strict; now also returns `algorithm: 'P-256'`.
- `parseMlDsaPasskeyKeyData(keyData: Uint8Array): MlDsaPasskeyKeyData` — ML-DSA passkey layout, strict: `algorithm`, `publicKeyHash`, `feePublicKey`, `credentialId`.
- `assertP256PublicKey(publicKey: Uint8Array): void` — throws unless an uncompressed point on P-256.
- `buildMlDsaKeyData(fields: MlDsaKeyDataFields): Uint8Array` — recovery or hardening `key_data`.
- `buildHardeningKeyData(publicKeyHash: Uint8Array): Uint8Array` — a hardening signer's `key_data` from the key's SHA-256 alone (ML-DSA-87, role hardening).
- `parseMlDsaKeyData(keyData: Uint8Array): ParsedMlDsaKeyData` — strict.

## Passkey keys (P-256 and ML-DSA)

- `passkeyPublicKey(algorithm: PasskeyAlgorithm, bytes: Uint8Array): PasskeyPublicKey` — checked: a P-256 point on the curve, or an ML-DSA key of its set's exact length (`invalid-length` otherwise). Copies.
- `isMlDsaPasskeyKey(key): boolean` — narrows to an ML-DSA key.
- `COSE_ALGORITHM` — `P-256` -7, `ML-DSA-44` -48, `ML-DSA-65` -49, `ML-DSA-87` -50.
- `PASSKEY_ALGORITHMS_OFFERED` — `pubKeyCredParams` lists: `p256Only` [-7], what the wallet asks for at creation on every network; `withMlDsa` [-50, -49, -48, -7], for tests and a future opt-in, only where the network has the ML-DSA passkey verifier and the key registry. Refuse an algorithm that was not offered.
- `passkeyAlgorithmOfCose(coseAlgorithm: number): PasskeyAlgorithm | null` — null for one the wallet does not use.
- `passkeyPublicKeyFromCose(cose: Uint8Array): PasskeyPublicKey` — a COSE_Key, strictly: EC2 P-256 with alg -7, or AKP (kty 7) with alg -48/-49/-50 and `pub` of exactly that length. Refuses repeated labels, private-key labels, indefinite lengths, trailing bytes.
- `passkeyFromAuthenticatorData(authenticatorData): { credentialId; publicKey }` — from a registration's attested credential data (AT flag; extensions only with ED).
- `passkeyPublicKeyFromSpki(spki: Uint8Array, coseAlgorithm: number): PasskeyPublicKey` — from `getPublicKey()` and `getPublicKeyAlgorithm()`: exactly the DER of that algorithm (ML-DSA: a 22-byte prefix).
- `passkeyPublicKeySpki(key): Uint8Array` — the reverse.

## Read an account

- `decodeRulePage(xdr: Uint8Array): RulePage` — the XDR returned by `get_context_rules`.
- `rulesFromPages(pages: { startId: number; page: RulePage }[]): ContextRule[]` — joins pages, checking they chain and hide nothing: at least one page, each moving forward within its `end_id`, `end_id` never shrinking, rule ids strictly rising. Rule names and tags that are not UTF-8 are read with U+FFFD instead of failing.
- `rulePageFromScVal(v: ScVal): RulePage` — strict.
- `contextRuleFromScVal(v: ScVal): ContextRule` — strict.
- `contextRuleTypeFromScVal(v: ScVal): ContextRuleType` — strict.
- `signerFromScVal(v: ScVal): Signer` — strict.
- `classifyRule(rule: ContextRule, verifiers: KnownVerifiers): ClassifiedRule` — `p256`, `p256-hardened`, `ml-dsa-passkey` (new: `Default`, no expiry, no policy, one signer on `verifiers.mlDsaPasskey` with exactly the section 5 layout), `recovery` or `custom` with a reason. Without `verifiers.mlDsaPasskey` such a rule is custom.
- `ruleProtection(rule: ClassifiedRule): ProtectionLevel` — level of one rule; an ML-DSA passkey rule is `post-quantum`.
- `accountView(rules: ContextRule[], verifiers: KnownVerifiers): AccountView` — passkeys, recovery, custom rules, Relay account, weakest level.
- `rulesForCredential(view: AccountView, credentialId: Uint8Array): PasskeyRule[]` — any algorithm; two while a protection switch is half done.
- `batchResults(ops: Op[], result: ScVal): OpResult[]` — typed result per operation of a `batch` call.
- `opFromScVal(v: ScVal): Op` — strict.
- `opsFromScVal(v: ScVal): Op[]` — strict.

## Build a batch

- `createWalletOps(params: { contracts; account; passkey; recovery; lookupSecretKey; passkeyName?; hardeningKeyHash? }): Op[]` — passkey rule, recovery rule, index registration; for an ML-DSA passkey its key registration first (rule ids stay 0 and 1).
- `addPasskeyOps(params: { contracts; name; passkey; hardeningKeyHash? }): Op[]` — one passkey rule; for an ML-DSA passkey the key's registration, then the rule (its id is the `AddRule` result, the last). With `hardeningKeyHash` (the SHA-256 of the hardening key, as an add request carries it) the two-signer rule; with an ML-DSA passkey it throws. Changed: the hash, not the key.
- `removeRuleOps(ruleId: number): Op[]` — remove a rule.
- `renameRuleOps(ruleId: number, name: string): Op[]` — rename a rule.
- `replaceRecoveryOps(params: { contracts; account; oldRuleId; recovery; lookupSecretKey }): Op[]` — add, register, remove.
- `protectionOnStep1Ops(params: { contracts; name; passkey; hardeningKeyHash }): Op[]` — add the two-signer rule. P-256 only: throws for an ML-DSA passkey (it has no hardening).
- `protectionOnStep2Ops(plainRuleId: number): Op[]` — remove the plain rule.
- `protectionOffStep1Ops(params: { contracts; name; passkey }): Op[]` — add the plain rule. P-256 only, likewise.
- `protectionOffStep2Ops(hardenedRuleId: number): Op[]` — remove the two-signer rule.
- `addPasskeyRuleOp(params: { contracts; name; passkey; hardeningKeyHash? }): Op` — an `AddRule` for a passkey.
- `addRecoveryRuleOp(params: { contracts; recovery; name? }): Op` — an `AddRule` for a recovery code.
- `registerRecoveryOp(params: { contracts; account; lookupSecretKey }): Op` — the `Call` to `register`.
- `passkeySigner(contracts: WalletContracts, passkey: PasskeyPublicKeys): Signer` — on the P-256 passkey verifier, or for an ML-DSA key on `contracts.mlDsaPasskeyVerifier` (throws without it).
- `registerPasskeyKeyOp(params: { contracts; publicKey }): Op` — `Call(keyRegistry, "register", [Bytes(pk)])` for an ML-DSA key; throws for P-256 or without `contracts.keyRegistry`.
- `hardeningSigner(contracts: WalletContracts, hardeningKeyHash: Uint8Array): Signer` — on the ML-DSA verifier, from the hardening key's SHA-256 (`mlDsaPublicKeyHash`). Changed: the hash, not the key.
- `recoverySigner(contracts: WalletContracts, recovery: RecoveryPublicKeys): Signer` — on the ML-DSA verifier.
- `passkeyRuleName(n: number): string` — `manatee#01` … `manatee#99`.
- `DEFAULT_RULE_NAMES` — `{ firstPasskey: 'manatee#01', recovery: 'recovery' }`.
- `opToScVal(op: Op): ScVal` — one `Op`.
- `opsToScVal(ops: Op[]): ScVal` — `Vec<Op>`, at most 32.
- `batchArgs(ops: Op[], keeperRuleId: number): [ScVal, ScVal]` — arguments of `batch`.
- `constructorArgs(ops: Op[]): [ScVal]` — `constructor_args` of `deploy`.
- `signerToScVal(s: Signer): ScVal` — one `Signer`.
- `contextRuleTypeToScVal(t: ContextRuleType): ScVal` — one `ContextRuleType`.
- `policiesToScVal(policies: PolicyInstall[]): ScVal` — `Map<Address, Val>` sorted.
- `ruleName(name: string): ScVal` — a name of at most 20 bytes.
- `ACCOUNT_LIMITS` — 32 ops, page 32, name 20 bytes, 15 signers, 5 policies, `key_data` 256.
- `walletAddress(networkPassphrase: string, deployer: string, ephemeralPublicKey: Uint8Array): string` — the account address before it exists.
- `walletDeployment(params: { networkPassphrase; deployer; wasmHash; ephemeralSecretKey; ops }): WalletDeployment` — the `deploy` call.
- `generateEphemeralKeyPair(): Ed25519KeyPair` — one-time deploy key.
- `deployPreimage(params: DeployParams): Uint8Array` — section 8 preimage.
- `deployMessage(params: DeployParams): Uint8Array` — section 8 message.
- `signDeploy(ephemeralSecretKey: Uint8Array, params: DeployParams): Uint8Array` — section 8 signature.
- `constructorArgsHash(constructorArgs: Uint8Array[]): Uint8Array` — `SHA-256(XDR(Vec(args)))`.
- `deployedAccountContractId(networkPassphrase: string, deployer: string, ephemeralPublicKey: Uint8Array): Uint8Array` — 32-byte id.
- `deployedAccountAddress(networkPassphrase: string, deployer: string, ephemeralPublicKey: Uint8Array): string` — `C…`.
- `recoveryIndexPreimage(indexContract: string, account: string): Uint8Array` — section 7 preimage.
- `recoveryIndexMessage(indexContract: string, account: string): Uint8Array` — section 7 message.
- `signRecoveryIndexRegistration(lookupSecretKey: Uint8Array, indexContract: string, account: string): RecoveryIndexRegistration` — `register` arguments.

## Authorise an entry

- `prepareAuthEntry(entry: AuthEntry | Uint8Array | string, options: { networkPassphrase; account; signatureExpirationLedger; contextRuleIds; expectedInvocation }): PreparedAuthEntry` — sets the expiry, returns the digest to sign. New and required: `expectedInvocation`, the call meant with exactly its allowed sub-invocations; an entry whose root invocation differs (compared as XDR) is refused, so an RPC's entry is never signed for another call.
- `completeAuthEntry(prepared: PreparedAuthEntry, signatures: SignerSignature[]): AuthEntry` — puts the `AuthPayload` in.
- `sameRuleForEveryInvocation(root: AuthorizedInvocation, ruleId: number): number[]` — `context_rule_ids` for one rule.
- `countInvocations(root: AuthorizedInvocation): number` — invocations in the tree.
- `invocationsInPreOrder(root: AuthorizedInvocation): AuthorizedInvocation[]` — root first.
- `authDigestPreimage(params: { account; contextRuleIds; signaturePayload }): ScVal` — `AuthDigestPreimage`.
- `authDigest(params: { account; contextRuleIds; signaturePayload }): Uint8Array` — what signers sign.
- `authPayload(contextRuleIds: number[], signatures: SignerSignature[]): ScVal` — `AuthPayload`, signers sorted.
- `signaturePayload(params: { networkId; nonce; signatureExpirationLedger; invocation; withAddress? }): Uint8Array` — host payload; `withAddress` for `ADDRESS_V2`.
- `entrySignaturePayload(networkId: Uint8Array, entry: AuthEntry): Uint8Array` — host payload by the entry's credential type.
- `encodeAuthEntry(entry: AuthEntry): Uint8Array` — XDR.
- `decodeAuthEntry(bytes: Uint8Array): AuthEntry` — strict XDR; refuses `ADDRESS_WITH_DELEGATES`.
- `encodeInvocation(inv: AuthorizedInvocation): Uint8Array` — XDR.

## Passkey assertions

- `passkeySigData(assertion: WebAuthnAssertion): Uint8Array` — P-256 `sig_data` from a browser assertion.
- `mlDsaPasskeySigData(params: { publicKey; authenticatorData; clientDataJSON; signature }): Uint8Array` — ML-DSA passkey `sig_data`: XDR of `{authenticator_data, client_data, public_key, signature}`; lengths checked.
- `passkeyAssertionSigData(publicKey: PasskeyPublicKey, assertion): Uint8Array` — either, by algorithm.
- `verifyMlDsaPasskeySignature(param, publicKey, authenticatorData, clientDataJSON, signature): boolean` — pure ML-DSA, empty context, over `authenticatorData || SHA-256(clientDataJSON)`.
- `verifyPasskeyAssertion(publicKey: PasskeyPublicKey, assertion): boolean` — either, by algorithm (P-256 from DER). Never throws.
- `assertionMessage(authenticatorData, clientDataJSON): Uint8Array` — what a passkey signs, unhashed.
- `derSignatureToCompact(der: Uint8Array): Uint8Array` — strict DER to `r || s` with a low `s`.
- `normaliseCompactSignature(signature: Uint8Array): Uint8Array` — low `s` for `r || s`.
- `checkAssertion(params: { authenticatorData; clientDataJSON; challenge; origin; rpId; type? }): AssertionCheck` — every local check; never throws. `clientDataJSON` with escapes or repeated keys is refused (the verifier on the chain reads it differently), and `topOrigin` counts as cross-origin.
- `verifyPasskeySignature(publicKey: Uint8Array, authenticatorData: Uint8Array, clientDataJSON: Uint8Array, compactSignature: Uint8Array): boolean` — ECDSA check.
- `assertionMessageHash(authenticatorData: Uint8Array, clientDataJSON: Uint8Array): Uint8Array` — what the passkey signs, hashed.
- `rpIdHash(rpId: string): Uint8Array` — `SHA-256(rpId)`.
- `AUTHENTICATOR_FLAGS` — `UP`, `UV`, `BE`, `BS` bits.
- `WEBAUTHN_LIMITS` — client data 1024, authenticator data 37.
- `P256_ORDER: bigint` — the P-256 group order.

## Add a passkey from another device

- `makePairingCode(params: { networkPassphrase; contractId; nonce? }): PairingCode` — a new pairing code.
- `parsePairingCode(text: string): PairingCode` — strict.
- `pairingIsForNetwork(pairing: PairingCode, networkPassphrase: string): boolean` — the new device's network check.
- `addRequestChallenge(pairing: PairingCode, passkey: NewPasskey): Uint8Array` — the assertion's challenge, over `alg || public_key || hardening_hash || fee_pk` and the credential id. Throws for a P-256 passkey without a 32-byte `hardeningKeyHash`, or an ML-DSA one with one.
- `buildAddRequest(passkey: NewPasskey, assertion: WebAuthnAssertion): string` — `MANATEE-ADD-1.…` for every passkey: about 550 characters for P-256, about 5,300 (ML-DSA-44) to 10,000 (ML-DSA-87) for ML-DSA (a series of QR codes, or copy and paste; the signature is checked before it is built).
- `parseAddRequest(text: string): AddRequest` — check 1 only; throws.
- `encodeAddRequest(request: AddRequest): Uint8Array` — the request bytes; a credential id outside 1..159 (P-256) or 1..189 (ML-DSA) bytes, or a signature of another length, is refused.
- `verifyAddRequest(params: { request; pairing; origin; rpId }): AddRequestCheck` — checks 1 to 5; never throws. `passkey.publicKey` carries the algorithm, `passkey.hardeningKeyHash` a P-256 passkey's hardening hash. Problem `algorithm`: an unknown `alg`, which an older layout's request also gives.
- `PAIRING` — prefixes, challenge domain, lengths, layout version, `p256Algorithm` (0x01), `hardeningHashLength`, lifetime. Removed: `requestPrefixMlDsa`, `challengeDomainMlDsa`, `requestVersionMlDsa`.
- `isEd25519PublicKey(bytes: Uint8Array): boolean` — canonical encoding of a point on Ed25519, not of small order.
- `WALLET_SITE` — RP ID and origin per network.

## Addresses

- `classifyDestination(text: string): Destination` — `G`, `M`, `C`, `W` or `invalid`.
- `muxAddress(address: string, id: bigint): string` — `G…` → `M…`, `C…` → `W…`.
- `unmuxAddress(address: string): { address: string; id: bigint }` — the reverse.
- `encodeAccountAddress(publicKey: Uint8Array): string` — `G…`.
- `decodeAccountAddress(address: string): Uint8Array` — strict.
- `encodeContractAddress(contractId: Uint8Array): string` — `C…`.
- `decodeContractAddress(address: string): Uint8Array` — strict.
- `encodeMuxedAccountAddress(publicKey: Uint8Array, id: bigint): string` — `M…`.
- `decodeMuxedAccountAddress(address: string): { publicKey: Uint8Array; id: bigint }` — strict.
- `encodeMuxedContractAddress(contractId: Uint8Array, id: bigint): string` — `W…`.
- `decodeMuxedContractAddress(address: string): { contractId: Uint8Array; id: bigint }` — strict.
- `decodeAddress(address: string): DecodedAddress` — `G…` or `C…`.
- `encodeStrKey(version: number, payload: Uint8Array): string` — any strkey.
- `STRKEY_VERSION` — version bytes of `G`, `C`, `M`, `B`, `L`, `W`.
- `scAddressFromStrKey(address: string): ScAddress` — from `G`, `C`, `M` or `W`.
- `scAddressToStrKey(address: ScAddress): string` — any kind.
- `networkId(networkPassphrase: string): Uint8Array` — `SHA-256(passphrase)`.
- `contractIdFromDeployer(networkPassphrase: string, deployer: string, salt: Uint8Array): Uint8Array` — id of a contract made by a contract.
- `stellarAssetContractId(networkPassphrase: string, code: string, issuer: string): Uint8Array` — id of a classic asset's Stellar Asset Contract.
- `classicAssetXdr(code: string, issuer: string): Uint8Array` — XDR of a classic `Asset` (alphanum 4 or 12).
- `NETWORK_PASSPHRASE` — mainnet and testnet.
- `P256_VERIFIER` — the deployed OpenZeppelin verifier per network.

## Contract values (ScVal)

- `encodeScVal(v: ScVal): Uint8Array` — XDR.
- `decodeScVal(bytes: Uint8Array): ScVal` — strict XDR.
- `scvVoid`, `scvBool(b)`, `scvU32(n)`, `scvI128(n: bigint)`, `scvBytes(b)`, `scvString(text)`, `scvSymbol(s)`, `scvVec(items)`, `scvAddress(address: string | ScAddress)`, `scvOption(v | null)` — constructors.
- `scvMap(entries: ScMapEntry[]): ScVal` — sorted as the host requires; rejects duplicates.
- `scvStruct(fields: Record<string, ScVal>): ScVal` — contract struct.
- `scvEnum(variant: string, ...fields: ScVal[]): ScVal` — contract enum.
- `compareScVal(a: ScVal, b: ScVal): number` — the host's order.
- `compareScAddress(a: ScAddress, b: ScAddress): number` — the host's order.
- `sortMapEntries(entries: ScMapEntry[]): ScMapEntry[]` — sorted; throws on duplicates.
- `expectType`, `expectU32`, `expectBytes`, `expectStringBytes`, `expectSymbol`, `expectAddress`, `expectVec`, `expectOption`, `expectStruct`, `expectEnum`, `expectArity` — strict readers; throw `invalid-value`.
- `base64Encode(bytes: Uint8Array): string` — standard base64, as RPC uses.
- `base64Decode(text: string): Uint8Array` — strict.

## Low-level XDR and section 7/8 bytes

- `XdrWriter`, `XdrReader`, `XdrError`, `encodeXdr(write)`, `decodeXdr(bytes, read)` — the codec.
- `writeScVal`, `readScVal`, `writeScAddress`, `readScAddress`, `writeContractExecutable`, `readContractExecutable`, `writeAuthEntry`, `readAuthEntry`, `writeInvocation`, `readInvocation` — codec parts.
- `scAddressXdr(address: string): Uint8Array` — `SCAddress` of `G…`/`C…`.
- `scValAddressXdr(address: string): Uint8Array` — `XDR(Address(x))`.
- `scValVecXdr(elementsXdr: Uint8Array[]): Uint8Array` — `XDR(Vec(...))` from element XDR.
- `SCV_VEC`, `SCV_ADDRESS`, `SC_ADDRESS_TYPE_ACCOUNT`, `SC_ADDRESS_TYPE_CONTRACT`, `PUBLIC_KEY_TYPE_ED25519`, `ENVELOPE_TYPE_CONTRACT_ID`, `CONTRACT_ID_PREIMAGE_FROM_ADDRESS`, `CONTRACT_ID_PREIMAGE_FROM_ASSET`, `ASSET_TYPE_CREDIT_ALPHANUM4`, `ASSET_TYPE_CREDIT_ALPHANUM12` — XDR discriminants.

## Constants and errors

- `RECOVERY_CODE`, `HKDF_OUTPUT_LENGTH`, `INFO`, `PRF_INPUT`, `PRF_OUTPUT_LENGTH`, `FEE_KEY_INDEX`, `USER_ID`, `KEY_DATA`, `ML_DSA_PARAM_BYTE`, `ML_DSA_ROLE_BYTE`, `ML_DSA_SIZES`, `ML_DSA_CONTEXT`, `AUTH_DIGEST_LENGTH`, `RECOVERY_INDEX_DOMAIN`, `DEPLOY_DOMAIN`, `ED25519_PUBLIC_KEY_LENGTH`, `ED25519_SECRET_KEY_LENGTH`, `ED25519_SIGNATURE_LENGTH`, `CONTRACT_ID_LENGTH`, `WASM_HASH_LENGTH` — spec constants.
- `ManateeError` — `{ code: ManateeErrorCode }`.
- `RecoveryCodeError` — `{ problems, wordCount, unknownWordPositions }`; no words.
- `assertLength(bytes: Uint8Array, length: number, what: string): void` — throws `invalid-length`.
- `ascii(text: string): Uint8Array`, `bytesToHex(b)`, `hexToBytes(s)`, `concatBytes(...b)`, `equalBytes(a, b)` — byte helpers.

## Types

- `RecoveryCodeCheck`, `RecoveryCodeProblem`, `RecoveryKeys`, `Ed25519KeyPair`, `MlDsaKeyPair`, `MlDsaParam`, `MlDsaRole` — keys.
- `UserId`, `PasskeyKeyData`, `P256PasskeyKeyData`, `MlDsaPasskeyKeyData`, `PasskeyKeyFields`, `MlDsaKeyDataFields`, `ParsedMlDsaKeyData` — encodings. `PasskeyKeyData` is now the union of the two passkey layouts.
- `PasskeyAlgorithm`, `PasskeyPublicKey` — `{ algorithm: 'P-256' | 'ML-DSA-44' | 'ML-DSA-65' | 'ML-DSA-87'; bytes }`.
- `Signer`, `ContextRuleType`, `ContextRule`, `RulePage`, `PolicyInstall`, `Op`, `OpResult` — section 9.
- `KnownVerifiers`, `RuleKind`, `CustomReason`, `ClassifiedRule`, `PasskeyRule`, `RecoveryRule`, `CustomRule`, `ProtectionLevel`, `AccountView` — account view. `KnownVerifiers` has an optional `mlDsaPasskey`; `RuleKind` adds `ml-dsa-passkey`, which `PasskeyRule` includes (its `passkey` holds `publicKeyHash`, not the key).
- `WalletContracts`, `PasskeyPublicKeys`, `RecoveryPublicKeys`, `WalletDeployment`, `DeployParams`, `RecoveryIndexRegistration` — batches and creation. `WalletContracts` has optional `mlDsaPasskeyVerifier` and `keyRegistry`; `PasskeyPublicKeys.publicKey` is now a `PasskeyPublicKey`.
- `AuthEntry`, `AuthCredentials`, `AddressCredentials`, `AddressCredentialType`, `AuthorizedInvocation`, `AuthorizedFunction`, `ContractIdPreimage`, `Asset`, `PreparedAuthEntry`, `SignerSignature` — authorisation.
- `WebAuthnAssertion`, `AssertionCheck`, `AssertionProblem` — assertions.
- `PairingCode`, `NewPasskey`, `AddRequest`, `AddRequestProblem`, `AddRequestCheck` — section 14. `NewPasskey` is a P-256 key with its `hardeningKeyHash`, or an ML-DSA key without one.
- `Destination`, `DecodedAddress`, `ScAddress`, `ScVal`, `ScValType`, `ScMapEntry`, `ContractExecutable` — addresses and values.
- `ManateeErrorCode` — error codes.

## With `@stellar/stellar-sdk` 17

Convert through XDR bytes; both sides read and write the same bytes (checked in `test/sdk.test.ts`).

| Value | Ours → SDK | SDK → ours |
|---|---|---|
| Authorisation entry | `xdr.SorobanAuthorizationEntry.fromXDR(encodeAuthEntry(e))` | `decodeAuthEntry(entry.toXDR())` |
| Entry from RPC (base64) | `xdr.SorobanAuthorizationEntry.fromXDR(text, 'base64')` | `prepareAuthEntry(text, { …, expectedInvocation })` takes base64 directly, and checks the entry is for the call you built |
| `ScVal` | `xdr.ScVal.fromXDR(encodeScVal(v))` | `decodeScVal(v.toXDR())` |
| Function result (`batch`, `get_context_rules`) | — | `decodeScVal(result.toXDR())`, then `batchResults` / `rulePageFromScVal` |
| Address | `Address.fromString(scAddressToStrKey(a))` | `scAddressFromStrKey(address.toString())` |

## Testing entry (`@manatee/core/testing`)

Not part of the main entry. `SoftAuthenticator` (a software P-256 passkey with deterministic signatures, RP ID and origin of your choice, flags UP|UV|BE|BS by default), `SoftMlDsaAuthenticator` (`{ seed; credentialId; param? }`, ML-DSA-87 by default: raw deterministic signatures with an empty context, as 1Password's), `SOFT_RP_ID`, `SOFT_ORIGIN`, `SOFT_FLAGS`. Both have `key` (a `PasskeyPublicKey`), `prf(input)` (the same output every time, as the PRF extension), `coseKey()` and `registrationAuthenticatorData()`. For tests and test vectors only.
