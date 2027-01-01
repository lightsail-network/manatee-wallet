# @manatee/chain API

Every export of `src/index.ts`, grouped by task. `test/unit/api.test.ts` fails if this list and the exports differ. Addresses are strkeys; amounts are `bigint` stroops; contract values are `@manatee/core` `ScVal`s. Everything that writes returns a `TxRecord` (or a `PreparedCall` holding one): store it, then `submitRecord`.

## Network access

- `RpcClient(options: { url; timeoutMs?; fetch? })` — JSON-RPC over `fetch`: `getLatestLedger`, `getNetwork`, `getLedgerEntries`, `simulateTransaction`, `sendTransaction`, `getTransaction`, `getFeeStats`, `call`. Ledger numbers in answers are checked; `getTransaction` must give `oldestLedger` too.
- `NetworkError` — could not reach the network or it did not answer sensibly; offer a retry.
- `postJson(url, body, { what; timeoutMs?; fetch?; signal? }): Promise<{ ok; status; text }>` — one POST of JSON, given up after 15 s by default: the answer whole, whatever its status; `NetworkError` when none comes, the signal's own reason once `signal` is aborted.
- `RpcError` — the server answered with an error `{ code, data }`.
- `ChainConfig` — `{ rpc, networkPassphrase, nativeToken, contracts, accountWasmHash, knownAccountWasmHashes, baseFee?, feeLimits?, feeRules?, aquarius? }`. `baseFee` is now the lowest inclusion fee, not the fee used. `contracts` has optional `mlDsaPasskeyVerifier` and `keyRegistry` (new). `aquarius` (new): see Swapping at Aquarius; without it the network has no swaps there.
- `DEPLOYMENTS` — the wallet's contracts on `mainnet` and `testnet`, each a `Deployment`: the one table the app and the recovery tool read. `test/unit/networks.test.ts` compares it with `contracts/deployments/`.
- `Deployment` — `{ networkPassphrase; rpcUrl; contracts }`: the contracts' addresses, the hash of the account code new wallets get and those of the codes recognised, hex.
- `configFromNetworkFile(file: NetworkFile, rpc?: Partial<RpcOptions>): ChainConfig` — from `app/local-network.json`; carries the two new contracts when the file has them.
- `supportsMlDsaPasskeys(cfg): boolean` — the network has both the ML-DSA passkey verifier and the key registry.
- `nativeTokenAddress(networkPassphrase): string` — XLM's token contract on a network.
- `walletContracts(cfg): WalletContracts` — verifiers, index, and (when there) the ML-DSA passkey verifier and key registry, for core's batch builders.
- `knownVerifiers(cfg): KnownVerifiers` — for core's classifier; with `mlDsaPasskey` when the network has it.
- `FetchLike`, `RpcOptions`, `NetworkFile`, `LatestLedger`, `LedgerEntryResult`, `GetLedgerEntriesResult`, `SimulateResult`, `SendResult`, `GetTransactionResult`, `FeeStats`, `FeeDistribution` — types.

## What transactions may cost

- `FeeLimits` — `{ call; creation; inclusion }`, stroops: the most a transaction's total fee, the creation's, and the inclusion part may be. One a person confirms may cost `call` over the fee they saw (`confirmedFeeLimit`).
- `DEFAULT_FEE_LIMITS` — 1 XLM, 2 XLM (the 5 XLM activation less what the Relay account keeps), 0.1 XLM.
- `feeLimits(cfg): FeeLimits` — the defaults with `cfg.feeLimits` over them.
- `expectedFee(cfg, resourceFee): Promise<bigint>` — the fee to show for a recorded call: its `resourceFee`, a quarter more for the verifiers, and the inclusion fee.
- `confirmedFeeLimit(cfg, shown): bigint` — the `maxFee` of a transaction whose fee a person was shown and confirmed: `feeLimits(cfg).call` more than `shown`.
- `FeeTooHighError` — a transaction would cost more than its limit: `fee`, `limit` (stroops). Nothing was signed by the fee payer.
- `inclusionFee(cfg, { soroban; operations; fresh? }): Promise<bigint>` — the 90th percentile of recent inclusion fees, between `minimumInclusionFee` and `maximumInclusionFee`; the minimum when the RPC cannot say. The network is asked at most every 15 seconds for each `RpcClient`; `fresh` asks now, as after a fee refused as too low.
- `minimumInclusionFee(cfg)`, `maximumInclusionFee(cfg, operations)` — 100 stroops (or `baseFee`), and 0.1 XLM shared by the operations.

## Reading

- `readWalletAccount(cfg, account): Promise<EntryState<WalletAccount>>` — code hash, known or not, rules, core's account view.
- `readContract(cfg, address): Promise<EntryState<ContractInstance>>` — whether a contract exists, and its Wasm hash.
- `isKnownAccountCode(cfg, wasmHash): boolean` — for the "unknown code" warning.
- `readRules(cfg, account): Promise<ContextRule[]>` — `get_context_rules`, page by page: 32 rules a page, halved down to 1 when a page goes over a network limit (many large custom rules).
- `readTokenBalance(cfg, token, holder): Promise<bigint>` — any token contract; XLM is `cfg.nativeToken`.
- `readClassicAccount(cfg, address): Promise<EntryState<ClassicAccount>>` — balance, sequence, signers, thresholds, locked, spendable, `sponsoring?`, `sponsored?`, and `keepSpendable?`, what the person has it keep (`KEEP_ENTRY`), read in the same request. The entry must be this account's; a negative balance or liability is refused, and the reserves counted are never below zero.
- `readMemoRequired(cfg, address): Promise<boolean>` — true for a G address with the [SEP-29](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0029.md) entry `config.memo_required` set to the single ASCII character `1`. Other address types skip the lookup.
- `signsAlone(account, publicKey): boolean` — the key (or the master key) has weight for every threshold of the account, the high one included.
- `lookupRecoveryIndex(cfg, lookupPublicKey): Promise<string | null>` — the account for a lookup key.
- `readRegisteredKey(cfg, hash): Promise<EntryState<Uint8Array>>` — an ML-DSA passkey's key from the key registry by its SHA-256, with `getLedgerEntries` (archived entries come back as `archived`); the bytes must be an ML-DSA key hashing to `hash`, else `RegistryKeyMismatchError`. `missing` when not registered or without a registry.
- `registryKeyLedgerKey(registry, hash): string` — the base64 `LedgerKey` of a registry entry (persistent `["Key", Bytes(hash)]`).
- `RegistryKeyMismatchError` — the registry (or the RPC) returned bytes that are not the key: do not trust it.
- `nonceState(cfg, { account; nonce; expirationLedger }): Promise<'used' | 'unused' | 'expired'>` — whether a signed authorisation was used, from its nonce entry: `used` (it took effect, never again), `unused` (not yet; it still could until the ledger), `expired` (it no longer can; whether it did is known only from the transaction).
- `nonceAlreadyUsed(failure): boolean` — whether a call failed because its authorisation's nonce was used before; with `replaces`, the earlier call was applied. From the `ContractCallError` of `completeContractCall`, or a `failed` outcome. Without diagnostic events, which not every RPC gives, it is false: ask `nonceState`.
- `nonceLedgerKey(address, nonce): string` — the base64 `LedgerKey` of that nonce entry.
- `simulateRead(cfg, contract, fn, args): Promise<ScVal>` — any read-only call.
- `simulateReadDetailed(cfg, contract, fn, args): Promise<ReadResult>` — the value and the archived entries the call read (it still reads them), with the simulation's `resourceFee` when the RPC gave one.
- `archivedEntriesOf(transactionData?: string): string[]` — the archived entries a simulation lists (`archivedSorobanEntries`), as base64 `LedgerKey`s. Indices outside the footprint are refused.
- `isContractCodeKey(key): boolean` — whether a base64 `LedgerKey` is contract code.
- `ContractCallError` — a call refused in simulation: `detail`, `events`, `errors`, `contractErrorCode` (the innermost contract error).
- `contractErrorCodeOf(failure): number | null` — the contract error a call failed with, from its `ContractCallError` or a `failed` outcome. Null for any other failure, and for an outcome without diagnostic events, which not every RPC gives.
- `eventErrors(events: string[]): EventError[]` — the errors in diagnostic events, innermost first: `contract` (null for the host), `errorType`, `code`, the `message` in words when there is one, and `byHost`, whether it is the host's own diagnostic event and not one a contract emitted.
- `accountLedgerKey(address): string`, `contractInstanceLedgerKey(contract): string` — base64 `LedgerKey`s.
- `contractInstanceFromEntry(entryXdr, address): ScVal` — a contract's instance from its `LedgerEntryData`, checked to be the instance of `address`.
- `entryFor(entries, key): LedgerEntryResult | null` — of the entries an RPC returned, the one for exactly `key` (compared as XDR).
- `classicAccountFromEntry(address, entryXdr): ClassicAccount` — a classic account from its `LedgerEntryData`, checked as `readClassicAccount` does.
- `isOverNetworkLimit(error): boolean` — a simulation refused for a network limit (entries, footprint, budget), not by the contract.
- `BASE_RESERVE` — 0.5 XLM in stroops.
- `EntryState<T>` — `missing`, `live` or `archived`. RPC 30 returns an archived entry with its value and `liveUntilLedgerSeq` 0.
- `WalletAccount`, `ReadResult`, `ContractInstance`, `ClassicAccount`, `ClassicSigner`, `EventError` — types.

## Listed assets and balances

- `ListedAsset` — `{ code; issuer; domain; order; contract; icon }`: an asset the wallet lists; `contract` is its Stellar Asset Contract, `icon` a bundled file name or null.
- `ClassicAsset` — `{ code; issuer }`.
- `MAINNET_ASSETS`, `TESTNET_ASSETS` — the reviewed lists (mainnet: 18 assets in our own order, by importance; testnet: Circle's USDC and EURC). XLM always comes first, outside the lists.
- `stellarAssetContract(asset, networkPassphrase): string` — the asset's token contract address.
- `readStellarAsset(cfg, contract): Promise<ClassicAsset | 'native' | null>` — which asset a contract is the Stellar Asset Contract of, proven in one `getLedgerEntries` request: the asset its instance names (`assetInfoOf`), accepted only when that asset's contract address, derived with `stellarAssetContract` (or XLM's), is `contract`. Null for anything not proven (no instance, Wasm code, another shape, another address); throws only when the network cannot be read.
- `assetInfoOf(instance): ClassicAsset | 'native' | null` — the asset in a Stellar Asset Contract's instance storage: `["AssetInfo"]` → `["Native"]`, or `["AlphaNum4" | "AlphaNum12", { asset_code; issuer }]` with the code's 4 or 12 bytes zero-padded. Proves nothing on its own.
- `byOrder(assets): T[]` — by `order`, 1 first, ties in list order.
- `listedAssetsFromJson(value, networkPassphrase): ListedAsset[]` — from a network file's `assets`, each checked; the contract must be the asset's own; `order` places it (missing: after the rest).
- `AssetLine` — the balance, available room, authorization and last modification ledger of a listed asset on a classic account.
- `readBalances(cfg, { holder; tokens; account?; accountAssets? }): Promise<BalanceRead>` — a contract's balances in Stellar Asset Contracts (persistent `["Balance", holder]` entries), and a classic account with its optional asset lines and modification ledger, in one `getLedgerEntries` request of at most `MAX_LEDGER_KEYS`. A missing entry is 0; an archived one still counts (`archived: true`).
- `tokenBalanceLedgerKey(token, holder): string`, `trustlineLedgerKey(account, asset): string` — base64 `LedgerKey`s.
- `canReceiveAsset(cfg, { account; asset; amount }): Promise<boolean>` — a `G…` account exists and has a trustline for the asset, authorised by the issuer, with room for the amount (the issuer itself needs none). One request.
- `MAX_LEDGER_KEYS` — 200.
- `BalanceRead`, `TokenBalance` — types.

The script scripts/refresh-assets.ts (run by hand: npm run refresh-assets) refreshes domains and icons from the issuers' stellar.toml for review. It keeps our order; StellarExpert's current rank is printed beside each asset as information only.

## Contract interfaces

What a contract says its functions take ([SEP-48](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0048.md)): only to name a call's arguments; the description is the contract's own word.

- `readContractFunctions(cfg, contract): Promise<ContractFunctions | 'stellar-asset' | null>` — the functions a contract's Wasm describes, in two `getLedgerEntries` requests (instance, then code, which must hash to what the instance names); `stellar-asset` for a Stellar Asset Contract (built in, no Wasm). Null for anything else; throws only when the network cannot be read.
- `contractFunctionsFromWasm(wasm): ContractFunctions | null` — local: the functions in the Wasm's one `contractspecv0` section, each input's name and outer type. A function given twice is left out. Null for no description or one that does not read; never throws.
- `contractCodeLedgerKey(wasmHash): string` — the base64 `LedgerKey` of contract code.
- `ContractFunctions`, `FunctionInput`, `Accepts` — types: functions by name, each input `{ name; accepts }`, `accepts` the ScVal types its value may be (`any` for `Val`; an Option adds `void`; a struct `map` or `vec`, a union `vec`, an enum `u32`, an error enum `error`, a MuxedAddress `address`).

## Inside a call

What a simulated call does inside, from the simulation's own diagnostic events; local, nothing is asked of the network. One trial run: on the ledger the call may do something else.

- `readTrace(events): Trace` — from base64 `DiagnosticEvent`s (`OpenCall.events`): `calls`, every call made inside in order with its depth, as the host recorded them, without those that failed and were caught (null when the events do not tell them), and `tokenEvents`, the `transfer`, `mint`, `burn` and `clawback` events of contracts. A token event is the word of the contract that emits it: rely only on a Stellar Asset Contract's. Never throws.
- `tracedArgs(args): readonly ScVal[]` — a call's arguments as `TracedCall.args` has them, to find it in a trace: the host writes one Vec argument as several, and a single Void as none.
- `readTokenDecimals(cfg, source, contract): Promise<number | null>` — what a token contract gives as its `decimals`, by simulation from `source`: its own word. Null unless a u32 of at most 38; throws when the call fails or the network cannot be read.
- `Trace`, `TracedCall`, `TokenEvent` — types.

## Network limits

- `readMinTemporaryTtl(cfg): Promise<number>` — the network's minimum lifetime of a temporary entry, in ledgers (`minTemporaryTTL` of the state archival setting), in one request: a used nonce entry stays readable at least this long. An answer without it is a `NetworkError`.

## Fee payers and records

- `softwareFeePayer(address, secretKey): FeePayer` — a fee key or the backup signer signs for the Relay account. Uses the key where it is (no copy): wiping it ends the payer.
- `externalFeePayer(address): FeePayer` — leaves the envelope unsigned, for export.
- `buildSignedRecord(cfg, params: BuildParams, payer): Promise<TxRecord>` — any transaction; throws `FeeTooHighError` over `params.maxFee` (default `feeLimits(cfg).call`). Records now carry `firstLedger`, `maxFee` and, after a fee raise, `supersedes` (all optional, so stored records still load).
- `rebuildRecord(cfg, record, sequence, payer, options?: { inclusionFee? }): Promise<TxRecord>` — same operations and authorisation, new sequence number or inclusion fee, same fee limit. Every earlier hash stays in `supersedes` (changed: also across sequence numbers).
- `nextSequence(cfg, address): Promise<bigint>` — throws `FeeAccountMissingError`.
- `recordFee(record): bigint` — the most a record's envelope pays (inclusion fee for each operation and resource fee).
- `submitRecord(cfg, record, options?: SubmitOptions): Promise<{ outcome: Outcome; record }>` — idempotent. With a fee payer that signs: a taken sequence number (`txBadSeq`) rebuilds only a call carrying the account's signed authorisation (its nonce), and only while that nonce is unused on the ledger (a used one means an envelope of this record was applied: it waits for it); anything else is watched, never resent, and answers `no-answer` (error `txBadSeq…`) so the caller checks again later and prepares anew once it is `expired`. A fee too low (`txInsufficientFee`) is raised with the same sequence number, within the limits. Network trouble while waiting is retried until the deadline.
- `checkRecord(cfg, record): Promise<Outcome | { status: 'pending' }>` — after a reload. Looks up every hash (the envelope and `supersedes`): a confirmed one wins; a failed one stays `pending`, within the bounds, while an earlier envelope of an authorised call is not seen, and once they are past it is `no-answer` unless the RPC still keeps every ledger that envelope could be in; the bounds use the most cautious of the answers. `expired` only once the ledger bounds exclude every next ledger and the RPC still keeps the ledgers it could have been in; otherwise `no-answer`.
- `sendRecord(cfg, record, { feePayer; onRecord?; pollIntervalMs?; maxWaitMs? }): Promise<SendOutcome>` — for a record built a moment ago and never sent: returns as soon as the network takes it (`accepted`), without waiting for a ledger; `refused` with the result codes; `no-answer` when unclear, and for any refusal after a send without a clear answer (that send may have been applied). A status `sendTransaction` answers that is not one it knows is no clear answer, never a refusal. A taken sequence number or a fee too low is rebuilt (`onRecord` first) only while no earlier envelope can have been taken.
- `recordAuthorizations(record): RecordAuthorization[]` — the account authorisations a record's envelope carries (address credentials): `account`, `nonce`, `expirationLedger` (usable while the ledger is at most that).
- `FeeAccountMissingError` — the Relay account does not exist yet.
- `FeePayer`, `TxRecord`, `BuildParams`, `SubmitOptions`, `Outcome`, `SendOutcome`, `RecordAuthorization` — types; an outcome is confirmed, failed, expired or no-answer. `BuildParams` and `TxRecord` take optional `timeBounds` and `minLedger` (a site's, kept through a rebuild).

## Classic operations on the Relay account

- `validPaymentMemo(memo)` — accepts a decimal uint64 ID or up to 28 UTF-8 bytes. Leading zeroes are preserved as text.
- `paymentMemoError(memo)` — returns `null` for a valid memo. An oversized ID gives `id-too-large`. For `too-long` text, `end` is the JavaScript string index after the last code point that fits.
- `prepareClassic(cfg, { feePayer; operations; label; memo?; validForLedgers?; maxLedger?; maxFee? }): Promise<TxRecord>` — a Relay account transaction.
- `signerChangeOps(change: SignerChange, account?): xdr.Operation[]` — removals first, then additions, then the master weight. Given the account, its own key goes by the master weight (the network refuses it as a signer).
- `MAX_ACCOUNT_SIGNERS` — 20.
- `paymentOp(destination, stroops, asset?)`, `createAccountOp(destination, stroops)` — operations.
- `changeTrustOp(asset, limitStroops?)` — a trustline for a classic asset on the source account (limit 0 removes it); for tests and tools.
- `stroopsToAmount(stroops): string` — the SDK's 7-decimal amount.
- `SignerChange` — `{ remove?; add?; masterWeight? }`.

## Contract calls authorised by the wallet

- `prepareContractCall(cfg, options: PrepareCallOptions): Promise<PreparedCall>` — simulate, check (entries, fee limit, shared code: before anyone signs; a simulation without a resource fee is refused) and sign the account's entry with a nonce of the wallet's own (random, not the RPC's), simulate again (authorisation enforced), assemble, sign the envelope; `maxFee?` raises the limit when the person agreed to an amount.
- `recordAuthorization(cfg, { source; call }): Promise<AuthEntry[]>` — the entries a call needs, unsigned.
- `signEntries(cfg, entries, signatureExpirationLedger, authorization, expected: ExpectedAuthorization): Promise<AuthEntry[]>` — checks the entries against the call (`checkAuthorizationEntries`), then signs the account's entry, keeps source-account ones. `expected` is new and required.
- `checkAuthorizationEntries(entries, expected, account?)` — every entry's root invocation is the call (compared as XDR) with exactly the expected sub-invocations (none by default), and with `account` exactly one entry is the account's (changed: none is refused too, `count`); throws before anything is signed.
- `simulateSignedCall(cfg, { source; call; entries }): Promise<ScVal | null>` — checks pre-signed entries without submitting (authorisation enforced).
- `recordContractCall(cfg, { source; call; account; ruleId; validForLedgers?; expectedSubInvocations?; replaces? }): Promise<RecordedCall>` — the first half: simulate and prepare the account's entry, with a nonce of the wallet's own; its `digest` is what the passkey signs. Authorisation valid 120 ledgers by default. Archived shared code is checked here already, before the tap (`SharedCodeArchivedError`). No fee is refused: the result carries the first simulation's `resourceFee` and `archivedEntries` for the fee to show (the final one is somewhat higher: it runs the verifiers), the latest ledger then (`recordedAt`, which `validForLedgers` counts from), the entry's `nonce` and the fee account as it was read (`feeAccount`). `replaces` (`{ nonce; expirationLedger }` of an authorisation signed before): the call takes over its nonce, so at most one of the two is ever applied, and expires no earlier than it, so go by the result's `expiresAt`. A nonce outside 0 to 2^63 - 1, or a call that would then be valid for more than 720 ledgers, throws; an authorisation already expired is ignored (a nonce of its own): find out first whether it was applied. Take it from `signedAuthorizationOf(error)` when `completeContractCall` failed, from `recordAuthorizations(record)` for a stored record, whether it failed on the ledger or its outcome is not known.
- `completeContractCall(cfg, unsigned, signatures, { feePayer; label; maxFee? }): Promise<PreparedCall>` — the second half, after the signers: simulate again, assemble, sign the envelope. `maxFee` (default `feeLimits(cfg).call`): `confirmedFeeLimit` of the fee that was shown; over it is a `FeeTooHighError`, with nothing signed by the fee payer.
- `batchCall(account, ops, keeperRuleId): ContractCall` — a `batch` call.
- `invocationOf(call, subInvocations?): AuthorizedInvocation` — local: a call as an authorisation entry has it, with the calls inside it that are authorised too (default none).
- `prepareUploadWasm(cfg, { feePayer; wasm; maxFee? }): Promise<TxRecord>` — installs contract code (tools and test networks); at most 50 XLM by default.
- `estimateRestoreFee(cfg, source, keys): Promise<bigint | null>` — what restoring entries alone would cost, for display.
- `ArchivedEntriesError` — an RPC prescribed a separate restore (`restorePreamble`). Now refused, never restored behind the caller's back: offer another RPC. (`onRestore` is ignored.)
- `SharedCodeArchivedError` — the call would restore archived contract code (`keys`), which all wallets share: refused; whoever runs the wallet renews it.
- `ForeignAuthorizationError` — the call needs another address's authorisation.
- `signedAuthorizationOf(error): SignedAuthorization | null` — after a failure of `prepareContractCall` or `completeContractCall` once the account had signed: `{ account; nonce; expirationLedger }`. Until that ledger the signed entry could still be applied; refuse an identical retry, or settle it with `nonceState`.
- `MAX_NONCE` — 2^63 - 1: the highest nonce the wallet makes, and the highest `replaces` takes over.
- `SignedAuthorization` — type.
- `AuthorizationMismatchError` — an entry is not for the call asked for: `reason` is `root`, `sub-invocations` or `count`. Thrown by `prepareContractCall`, `recordContractCall` and the recovery tasks before any signer is asked; treat it like a network that cannot be trusted (offer another RPC).
- `AuthorizationExpiredError` — the authorisation (or the envelope) is past its last ledger: `ledger`. Record and sign again.
- `recordOpenCall(cfg, { source; call; account }): Promise<OpenCall>` — a call a site asked for: the account's one entry with whatever sub-invocations the call makes, a nonce of the wallet's own, or none (the Relay account only pays). Source-account credentials and entries for any other address are `ForeignAuthorizationError`; two entries for the account, or one for another call, `AuthorizationMismatchError`; the fee and shared code as for `recordContractCall`. `events` is the simulation's, for `readTrace`; `recordedAt` the latest ledger then.
- `openCallToSign(cfg, open, ruleId, expiresAt): UnsignedCall` — local: the entry prepared for a rule and an expiry, for `completeContractCall`. Again with another rule or expiry, same nonce.
- `completeFeeOnlyCall(cfg, open, { feePayer; label; validForLedgers?; maxFee?; timeBounds?; ledgerBounds? }): Promise<PreparedCall>` — an open call without the account's entry: simulated again (enforced), assembled, signed by the fee payer; 60 ledgers by default, `maxFee` as for `completeContractCall`.
- `ContractCall`, `AuthorizationRequest`, `AccountSigner`, `AccountAuthorization`, `PreparedCall`, `RestoreInfo`, `PrepareCallOptions`, `UnsignedCall`, `RecordedCall`, `ExpectedAuthorization`, `OpenCall` — types. `PrepareCallOptions` and `completeContractCall` take `timeBounds?` and `ledgerBounds?`: a site's, kept on the envelope, whose last ledger is then no later than the site's. `PrepareCallOptions` and `recordContractCall` take `expectedSubInvocations?` (default none); pre-signed entries are checked too, and without `validForLedgers` the envelope lasts as long as they do.

## Requests from a site

What the wallet's authorisation page takes from a site, and checks, before anything is shown.

- `readSiteOperations({ operations; memo?; preconditions? }): SiteTransaction` — what a site hands over with `submitOperations`, each base64 XDR. Keeps the call, the host function's bytes and the bounds. Exactly one `InvokeHostFunction` calling a contract with no source of its own, a memo of none if any, and only time and ledger bounds. An empty list or XDR that does not parse is `invalid-xdr`; more than `SITE_OPERATIONS_LIMIT` items (before any is read), more operations, another operation or host function, or other preconditions `unsupported-option`; an operation source, a memo or an entry with source-account credentials `invalid-transaction`; an entry already signed by anyone, or credentials with delegates, `unsupported-option`; other unsigned entries are ignored.
- `checkSiteBounds(tx, now: { seconds; ledger }, margin?)` — `expired` when the bounds passed or nearly; `invalid-transaction` when they open later, close before they open, or lie beyond `SITE_TIME_LIMIT`.
- `siteAuthorizationExpiry(tx, wanted): number` — the expiration ledger for the account's signature in a site's transaction: `wanted`, or at most the ledger before the site's upper ledger bound (exclusive), so the authorisation can be used in no ledger the transaction could not be in. Time bounds do not change it.
- `readSitePreimage(text, { networkPassphrase; account; latestLedger; marginLedgers? }): SitePreimage` — SEP-43's `signAuthEntry` input: a `HashIdPreimage` of a Soroban authorisation (with or without the address). Anything else, a whole entry included, is `invalid-xdr`; another network `network-mismatch`; another address in it `address-mismatch`; the site's expiry past or nearly `expired`, beyond `SITE_ENTRY_MAX_LEDGERS` `expiry-too-long`. `signaturePayload` is SHA-256 of the bytes, what `__check_auth` receives.
- `forbiddenContracts(cfg, account, view): Set<string>` — the account, its rules' verifiers and policies, the wallet's public contracts.
- `checkInvocations(call, roots, forbidden)` — every node a contract function on a contract not forbidden, the call too: else `forbidden-invocation`.
- `innerInvocations(root): AuthorizedInvocation[]` — the tree after its root, in order.
- `checkSignedSiteTransaction(record, sent, feeAccount, account)` — before the transaction the wallet built and signed for a site's operation goes out: same host function bytes, Relay account source, one operation, no memo, only the account's entries, bounds within the site's, no authorisation usable past them (`siteAuthorizationExpiry`). Throws otherwise.
- `operationsHandOver(record, account, nonce: { signedAt; nonceLedgers } | null): OperationsHandOver` — what a site is handed for each envelope of a `submitOperations` request, never the envelope: `txHash`, `hashes` (this one first, then `supersedes`), `firstLedger`, `maxLedger`, and, when the record carries the account's authorisation, `authorization`: `nonceKey` (base64 `LedgerKey` of its nonce entry), `expirationLedger`, and `conclusiveUntilLedger`, `signedAt + nonceLedgers - 1` (`signedAt`: the latest ledger known when the signature was made, the one its expiration is counted from; `nonceLedgers`: `readMinTemporaryTtl`; `nonce` required then): read up to that ledger, an absent nonce entry means it was never used. The same for every rebuild of one request. Throws for an authorisation of another address or more than one.
- `buildSiteOperation({ call; auth? }): string` — for tests and tools: the operation as a site hands it to `submitOperations`, base64.
- `sitePreimageOf(networkPassphrase, entry): string` — for tests and tools: the preimage of an entry with address credentials, as a site sends it to `signAuthEntry`.
- `SiteRequestError` — a request refused: `reason` is a `SiteRefusal`.
- `SITE_XDR_LIMIT`, `SITE_OPERATIONS_LIMIT`, `SITE_ENTRY_MAX_LEDGERS`, `SITE_TIME_LIMIT` — 200 000 base64 characters; 100 operations; 720 ledgers; the latest time bound a transaction can be built with (8.64e12 s, a JavaScript date's limit).
- `SiteTransaction`, `SitePreimage`, `SiteRefusal`, `OperationsHandOver` — types.

## Signers

- `passkeyAccountSigner(params: PasskeySignerParams): AccountSigner` — one WebAuthn assertion (by the caller's `assert`), plus the hardening key when given the PRF output. For an ML-DSA passkey pass `publicKey` (required: it goes into every signature); `hardening` with an ML-DSA key throws.
- `recoveryCodeAccountSigner(signer, keyPair, options?): AccountSigner` — the recovery code in software.
- `combinedAccountSigner(...signers): AccountSigner` — several keys of one rule.
- `passkeySignature(signer, assertion, publicKey?): SignerSignature` — checks the assertion locally first. P-256 from `key_data`; ML-DSA needs `publicKey`, which must hash to the `key_data` and be of its parameter set; `sig_data` by algorithm.
- `mlDsaSignature(signer, keyPair, digest, options?): SignerSignature` — checks the key matches `key_data`.
- `SignerMismatchError` — the key or assertion is not the signer's.
- `PasskeySignerParams` — `{ signer; publicKey?; assert; hardening?: { signer; contractId; prf } }`.

## Creating a wallet

- `creationAddress(cfg, ephemeralSecretKey): string` — the address before anything exists.
- `planWalletCreation(cfg, keys: CreationKeys, options?): Promise<CreationPlan>` — creation request and the passkey's 30-day pre-signed check; no secret inside. `keys.passkey.publicKey` is a core `PasskeyPublicKey`; with an ML-DSA one the constructor registers its key before rule 0 (throws without the two contracts), and `signPasskeyCheck` is a `passkeyAccountSigner` given `publicKey` (its key is public anyway). The passkey's check may come already signed. The recovery code signs no check any more (its signature would carry its ML-DSA public key to the RPC): `keys.signRecoveryCheck` is optional and ignored, and `plan.checks.recovery` is absent (older stored plans may still have one). Check the code's keys with core's `selfCheckRecoveryCode` while the words are in memory.
- `presignCheck(cfg, { account; ruleId; expiresAt; sign }): Promise<PresignedCheck>` — signs one check, for an account that need not exist yet. Passkeys only: never with the recovery code, whose public key must not reach the RPC before a real transaction.
- `creationFunding(cfg, plan): Promise<FundingState>` — `missing`, `short` or `funded` (`activationMinimum`).
- `prepareDeployment(cfg, plan, feePayer): Promise<PreparedCall>` — the `deploy` call, at most `feeLimits(cfg).creation`.
- `verifyCreation(cfg, plan): Promise<CreationState>` — `missing`, `different` (`reason`: `code`, `rule n`, `index`, `registry`: an ML-DSA passkey's key not read back byte for byte from the registry) or `created`; success whoever submitted. The code hash is checked before anything of the contract runs in simulation, and the recovery index must name the account.
- `runPresignedChecks(cfg, plan)` — simulates the passkey's check: `{ passkey: CheckResult; recovery: CheckResult }`, where `recovery` is always `{ ok: true, notSimulated: true }` (a stored recovery check is not simulated; `verifyCreation` compares the recovery signer's whole `key_data` instead).
- `prepareAddBackupSigner(cfg, plan, feePayer): Promise<TxRecord | null>` — the recovery code's backup signer.
- `emptyBatchEntry(account, keeper, expiration): AuthEntry` — an unsigned `batch([], keeper)` entry.
- `planOps(plan): Op[]` — the constructor's operations.
- `PRESIGNED_CHECK_LEDGERS` — 30 days of ledgers.
- `CreationPlan`, `CreationKeys`, `PresignedCheck`, `FundingState`, `CreationState`, `CheckResult` — types.

## Money rules

- `FeeAccountRules` — `{ keepSpendable; moveThreshold; lowSpendable; topUpFee; activationMinimum; recoveryMinSpendable }`, stroops: the Relay account's amounts.
- `DEFAULT_FEE_RULES` — keep 2 XLM, move above 0.1, top up below 1, 0.02 for the top-up's own fee, activation 5, 0.05 to pay in recovery.
- `KEEP_CHOICES` — 2, 5, 10 and 20 XLM: what a person can have the Relay account keep spendable.
- `KEEP_ENTRY`, `keepLedgerKey(address)`, `keepValue(stroops)` — the data entry with that choice (spec/formats.md section 17): its name, ledger key and value.
- `classicAccountIn(entries, address): EntryState<ClassicAccount>` — the account, with that choice, among the entries of a request for both keys.
- `keptSpendable(rules, account): bigint` — the choice, or the network's `keepSpendable`.
- `keepOp(stroops | null): xdr.Operation` — writes the choice; null removes the entry, for the network's amount.
- `feeRules(cfg): FeeAccountRules` — the defaults with `cfg.feeRules` over them.
- `feeAccountStatus(cfg, account: ClassicAccount): FeeAccountStatus` — by the network's amounts (`cfg` is new): keep, excess, spendable, whether to move or top up.
- `prepareMoveExcess(cfg, { feePayer; wallet; token? }): Promise<PreparedCall | null>` — leaves at least `keep` after its own fee: sized from a pass nobody signs, and sized again if the fee comes out higher. Null when what is left to move is not above `moveThreshold`.
- `prepareTopUp(cfg, { feePayer; authorization; amount; token?; validForLedgers? }): Promise<PreparedCall>` — `amount` from the wallet to the Relay account.
- `transferCall(token, from, to, amount): ContractCall` — a token `transfer`.
- `FEE_RULES` — `relayWait`: 24 ledgers of quiet before automatic transfers, on every network. The amounts it held are in `feeRules(cfg)`.
- `FeeAccountStatus` — type.

## Sending

- `prepareSend(cfg, { feePayer; authorization; to; amount; token?; asset?; validForLedgers? }): Promise<SendPreparation>` — checks first; nothing is signed when a check fails.
- `recordFirstRelayTransfer(cfg, { account; source; ruleId; asset; to; amount })` — prepares a transfer to the Relay account before it takes that asset. Only the Relay account is in the authorization. Add the asset after confirmation and before completing the call.
- `checkSend(cfg, { from; to; amount; token?; asset? }): Promise<SendCheck>` — destination kind, balance, new-account minimum; for `C…`/`W…`, `contractExists`: false means nothing is there and a send is lost, so ask for a confirmation that says so. With `asset` (a classic asset, whose contract must be `token` when both are given), a send to `G…`/`M…` is checked with `canReceiveAsset`: `destinationCanReceive`, and the problem `cannot-receive`.
- `NEW_ACCOUNT_MINIMUM` — 1 XLM.
- `SendProblem`, `SendCheck`, `SendPreparation` — types.

## Swapping

What any place to swap at needs; the places have sections of their own.

- `minimumReceived(amountOut, marginBps): bigint` — the least to accept for a quote, rounded down.
- `priceImpact(full, reference): number` — by which fraction the rate of `full` is worse than that of a small swap of the same tokens, rounded down to nine decimals; 0 when it is not. Two `ok` quotes will do.
- `SwapAmounts` — `{ amountIn; amountOut }`, what `priceImpact` compares: an `ok` quote will do.

## Swapping at Aquarius

One token for another through the Aquarius AMM, in one call the wallet authorises: quote, record with a minimum, the passkey, complete, submit. All of it needs `cfg.aquarius`; without it these functions throw.

- `MAINNET_AQUARIUS`, `TESTNET_AQUARIUS` — the `AquariusConfig` of each network: Aquarius's router and path API, no collector.
- `findAquariusRoute(cfg, { tokenIn; tokenOut; amountIn; signal? }): Promise<AquariusRoute | null>` — asks the path API and checks its route. Null when there is none, or Aquarius does not know a token. `NetworkError` when the API cannot be reached or does not answer sensibly; `AquariusRouteError` for a bad route. The API's own amounts are not returned: they are no quote. `signal` aborts the request.
- `aquariusRouteFromXdr(chainXdr, { tokenIn; tokenOut }): AquariusRoute` — local: reads a base64 `swaps_chain` and checks it: 1 to 4 pools, each holding the token that goes in and the one that comes out, from `tokenIn` to `tokenOut`. The route keeps it both ways: `swapsChain` for the call, and `swapsChainXdr` as given, to tell one route from another.
- `AquariusRouteError` — a route that cannot be read or does not lead from one token to the other.
- `quoteAquariusSwap(cfg, { account; tokenIn; tokenOut; amountIn; signal? }): Promise<AquariusQuote>` — what a swap would give now: a route, then the swap itself simulated with no minimum. `ok` with `route`, `amountIn`, `amountOut` and `resourceFee` (stroops, an estimate; the final one is somewhat higher), or not `ok` with a `reason`: `no-route`, `insufficient-balance` (the account must hold `amountIn` for the simulation), `refused` (the swap fails on this route now). No signer is asked. Network trouble and a bad route are thrown. Once `signal` is aborted, the path request is too, no later step starts, and the quote rejects with the signal's reason (an `AbortError` by default), never a `NetworkError`.
- `quoteAquariusRoute(cfg, { account; route; amountIn; signal? }): Promise<AquariusQuote>` — the same on a route already known, for its amount or another: only the simulation, the path API is not asked. Never `no-route`.
- `aquariusSwapCall(cfg, { account; route; amountIn; minOut }): AquariusSwapCall` — local: the contract call and the `expectedSubInvocations` its authorisation must carry, exactly one transfer of the token paid, to the router or the collector.
- `recordAquariusSwap(cfg, { source; account; ruleId; route; amountIn; minOut; validForLedgers?; replaces? }): Promise<RecordedCall>` — `recordContractCall` for a swap: anything but that authorisation is an `AuthorizationMismatchError`. `minOut` must be above zero. `replaces`: the authorisation of an earlier swap that failed after it was signed, or whose outcome is not known; without it both could go through. Finish with `completeContractCall`.
- `aquariusReceived(returnValue): bigint | null` — what a confirmed swap brought, from its outcome's `returnValue`; null when the RPC did not give it, though the swap happened.
- `aquariusPriceMoved(failure): boolean` — whether a swap failed because the price went past its minimum: from the `ContractCallError` of `recordAquariusSwap` or `completeContractCall`, or a `failed` outcome. An outcome without diagnostic events, which not every RPC gives, is false.
- `AquariusConfig`, `AquariusCollector`, `AquariusRoute`, `AquariusSwapCall`, `AquariusQuote` — types. `AquariusConfig` is `{ router; pathApi; collector?; timeoutMs?; fetch? }`; `collector` is `{ address; feeFraction; denominator }`: swaps then go through that contract, which keeps `ceil(output × feeFraction / denominator)`, and every amount and minimum is after its fee.

## Account changes

- `prepareBatch(cfg, { feePayer; authorization; ops; label; validForLedgers? }): Promise<PreparedCall>` — any `batch` through the keeper.
- `prepareFeeSignerChange(cfg, { feePayer; change; label? }): Promise<TxRecord | null>` — the Relay account's signers, as they stand now: present keys not added again, absent ones not removed, the account's own key by its master weight. Throws `TooManySignersError` past 20.
- `TooManySignersError` — the Relay account would have more than 20 signers.
- `prepareAddPasskey(cfg, { …BatchParams; name; passkey; hardeningKeyHash? })` — step 2, after its fee signer. An ML-DSA passkey: its key's registration then its rule, one batch; verify its assertion with that key before (core `verifyPasskeyAssertion` or `verifyAddRequest`), and `checkPasskeyRule` after. With `hardeningKeyHash` (the SHA-256 of a P-256 passkey's hardening key, as its add request carries it) the two-signer rule; with an ML-DSA passkey it throws. Changed: the hash, not the key.
- `checkPasskeyRule(cfg, { account; passkey: PasskeyPublicKeys; hardeningKeyHash? }): Promise<PasskeyRuleCheck>` — after adding a passkey: its rule is `Default`, no expiry, no policy, exactly the computed signers (with `hardeningKeyHash`, the passkey's then the hardening key's); for ML-DSA also the registry entry read back (`different`, `registry`). `ok` with `ruleId`, `missing` or `different`.
- `passkeyRuleCheck(rules, contracts, passkey, hardeningKeyHash?): PasskeyRuleCheck` — the rule part on rules already read.
- `PasskeyRuleCheck` — type.
- `prepareRemoveRule(cfg, { …BatchParams; ruleId })` — step 1, then the fee signer.
- `prepareRename(cfg, { …BatchParams; ruleId; name })` — rename.
- `prepareRemoveBackupSigner(cfg, { feePayer; feeAccount; backupSignerPublicKey }): Promise<TxRecord | null>` — replacing the recovery code, first: the old code's backup signer off the Relay account (fee key only); null when it is not a signer. The fee payer must be the Relay account, and its key cannot be the one removed.
- `prepareReplaceRecovery(cfg, { …BatchParams; oldRuleId; recovery; lookupSecretKey })` — add, register, remove in one batch; then the new backup signer on, any stale one off (`feeSignerHousekeeping`).
- `prepareProtectionOn(cfg, { …BatchParams; name; passkey; hardeningKeyHash })`, `prepareProtectionOnFinish(cfg, { …BatchParams; plainRuleId })` — protection on. P-256 passkeys only: throws for an ML-DSA one (post-quantum already, no hardening).
- `prepareProtectionOff(cfg, { …BatchParams; name; passkey })`, `prepareProtectionOffFinish(cfg, { …BatchParams; hardenedRuleId })` — protection off. P-256 only, likewise.
- `prepareUndoProtectionStep(cfg, { …BatchParams; addedRuleId })` — undo a first step.
- `checkRecoveryRule(cfg, { account; recovery: RecoveryPublicKeys }): Promise<RecoveryRuleCheck>` — after a creation or replacement confirmed: the code's rule is `Default`, without expiry or policy, with one signer on the known ML-DSA verifier whose `key_data` is byte for byte what the wallet computed. `ok` with `ruleId`, `missing`, or `different` (`key-data`, `context`, `expiry`, `policies`, `signers`). Reads the rules only; the code signs nothing.
- `recoveryRuleCheck(rules, contracts, recovery): RecoveryRuleCheck` — the same on rules already read.
- `RecoveryRuleCheck` — type.
- `feeSignerSteps(view, feeAccount, signer?): SignerChange[]` — the changes that put the Relay account's signers right, one transaction each: removals first, additions (within 20 signers), the signing key's own removal last; additions first only when the removals would leave no key that can sign. With custom rules on the account nothing is removed, only added.
- `feeSignerHousekeeping(view, feeAccount, signer?): SignerChange | null` — the next of those steps (changed: removals and additions no longer come together; apply it and ask again).
- `BatchParams` — `{ feePayer; authorization; validForLedgers? }`.

## Signing in

- `signInData(cfg, { contractId; credentialId; feePublicKey? }): Promise<SignInData>` — the credential's rules, its `publicKey` (new: P-256 from `key_data`, ML-DSA from the key registry, checked against the rule's hash; null with no rule), the Relay account, whether this fee key signs, pending signer changes, excess, top-up. New state `key-unavailable` (`reason`: `not-registered` or `different-key`) when an ML-DSA rule's key cannot be read: the passkey is still on the account, never report it as removed.
- `passkeyKeyOf(cfg, rules: PasskeyRule[])` — the key of a credential's rules, as `signInData` reads it: `{ state: 'ok'; publicKey }`, `not-registered` or `different-key`.
- `SignInData` — `no-account`, `key-unavailable` or `ready`.

## Recovery tool

- `findWalletByRecoveryCode(cfg, words, account?): Promise<RecoveryLookup>` — `not-registered`, `no-account`, `archived`, `revoked`, `unsupported` or `found`.
- `recoveryAuthorization(found): AccountAuthorization` — the recovery code signing through its rule.
- `recoveryFeeSources(cfg, found)` — `{ walletFeeAccount; ownAccount }`, each `FeeSource` with `usable` (the key signs alone and it holds the network's `recoveryMinSpendable`) and `signs` (new).
- `prepareRecoveryTransfer(cfg, { found; feePayer; to; amount; token?; validForLedgers? }): Promise<PreparedCall>` — move assets out.
- `RecoveryCodeKeys`, `RecoveryLookup`, `FeeSource` — types.

## With `@stellar/stellar-sdk`

- `toSdkScVal(v: ScVal): xdr.ScVal`, `fromSdkScVal(v: xdr.ScVal): ScVal` — through XDR bytes.
