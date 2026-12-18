# The popup protocol

How [`@lightsail-network/manatee-wallet-sdk`](../README.md) and the wallet's `/connect` page talk. Read this to write another client, or a wallet that the same client can open. To use the SDK you don't need it.

The SDK and the wallet's `/connect` page talk with `postMessage`. Every message is plain JSON with `protocol: "stellar-wallet-popup"`. Nothing in it is specific to Manatee.

| From | `type` | Fields | Sent to |
|---|---|---|---|
| Wallet window | `ready` | `versions: [1]`, `wallet: { name, rdns, version }` | `"*"` |
| Site | `request` | `v: 1`, `id`, `method`, `params`, `sdk: { name, version }` | The wallet's origin |
| Wallet window | `event` | `id`, `event: "signed"`, `data: { txHash, hashes, firstLedger, maxLedger, authorization? }` (only for `submitOperations`) | The site's origin |
| Site | `ack` | `id`, `txHash` (only for `submitOperations`) | The wallet's origin |
| Wallet window | `response` | `id`, and `result` or `error`, or both (a transaction sent that didn't succeed) | The site's origin |
| Site | `cancel` | `id` | The wallet's origin |
| Wallet window | `closing` | | The site's origin |

1. The SDK starts listening, then opens `<wallet>/connect` with `window.open`: a random window name, `popup,width=420,height=720`, and no `noopener`, so the window can answer through `window.opener`.
2. The wallet page loads and sends `ready` to its opener. It doesn't know the site yet, so it sends to `"*"`; the message carries nothing private.
3. The SDK checks that `event.origin` is the wallet's origin and `event.source` is the window it opened, then sends one `request`. `params` is `{}` for `getAddress`, `{ authEntry, opts }` for `signAuthEntry` and `{ operations, opts }` for `submitOperations`. The SDK never sends `signTransaction`: it answers `-5` itself. A wallet for a contract account that gets one (from another client) answers `-5`, `reason: "unsupported-method"`.
4. The wallet checks `event.source === window.opener`, takes `event.origin` as the site (shown to the person in full; nothing the site says about itself is shown), and answers only to that origin.
5. The wallet sends `response` and closes the window. A refusal stays on screen until the person closes it. For `getAddress` the `result` is `{ address }`.

## `submitOperations`

`submitOperations`, `getOperationsStatus` and the codes `-5` and `-6` come from the [SEP-43 pull request](https://github.com/stellar/stellar-protocol/pull/2081) that adds them.

```json
{ "protocol": "stellar-wallet-popup", "type": "request", "v": 1, "id": "<message id>", "method": "submitOperations",
  "params": { "operations": ["<base64 Operation>"],
              "opts": { "networkPassphrase": "...", "address": "C...", "memo": "<base64 Memo>", "preconditions": "<base64 Preconditions>", "requestId": "<request id>" } },
  "sdk": { "name": "...", "version": "..." } }
```

`opts.requestId` is always there: the site's own, or one the SDK made. It is 1 to 128 characters; a window that gets a request without one, or with another, refuses it with `-3`, `reason: "invalid-transaction"`. The wallet doesn't store it; it gives it back in the answer. It is not the message's own `id`, which every message of this protocol has.

1. Before each envelope goes out, the first and any one rebuilt while sending, the wallet sends `signed` with what identifies it, and not the envelope: the site never holds a transaction it could send itself.

   ```json
   { "protocol": "stellar-wallet-popup", "type": "event", "id": "<message id>", "event": "signed",
     "data": { "txHash": "<hex>", "hashes": ["<hex>", "..."], "firstLedger": 123, "maxLedger": 183,
               "authorization": { "nonceKey": "<base64>", "expirationLedger": 183, "conclusiveUntilLedger": 902 } } }
   ```

   - `hashes`: every hash that may be the one applied, the envelope's own first. `firstLedger`, `maxLedger`: the ledgers it can be in (`firstLedger <= L < maxLedger`).
   - `authorization`: there when the transaction carries the account's signed authorization (address credentials), absent when the call needs nothing from the account but the fee. `nonceKey` is the base64 XDR of the `LedgerKey` of its nonce entry (`ContractData`: the account, `LedgerKeyNonce(nonce)`, `TEMPORARY`). `expirationLedger` is its `signatureExpirationLedger`: it can be used in ledger L only when `L <= expirationLedger`. `conclusiveUntilLedger`: read at a ledger no later than this, an absent nonce entry proves the authorization was never used (the wallet works it out from when the transaction could first be applied and how long a used nonce entry is kept). The client finds the authorization inside an envelope by the bytes the entry's XDR has in a row: the `ScAddress` and the nonce, both taken from `nonceKey`, then `expirationLedger` as 4 bytes, big-endian.
2. The SDK checks them (at most 16 `hashes`, hex, including `txHash`; the two ledgers whole numbers above zero, `firstLedger < maxLedger`; `nonceKey` the base64 XDR of a nonce entry's key, 56 bytes for a contract or 60 for an account, with `CONTRACT_DATA`, the address type, `LEDGER_KEY_NONCE` and `TEMPORARY` where they belong; `expirationLedger` and `conclusiveUntilLedger` ledger numbers; other fields dropped), stores them on the site, and only then answers `{ type: "ack", id, txHash }`. It does not acknowledge an event it cannot read, one it cannot store durably, or a rebuilt envelope that drops a hash stored before or comes with another authorization.
3. The wallet sends the envelope only once the `ack` for its `txHash` has come. Without one within 15 seconds it sends nothing and answers `-1`, `reason: "site-unreachable"`.
4. The answer goes out as soon as the network has taken the transaction, and the window closes: `result: { requestId }`. When the wallet cannot tell whether the network took it, it answers `{ requestId }` too, and the window stays open for the person. Nothing more is sent to the site. Once the site has the `requestId`, the wallet does not replace the envelope with one that has another hash.

An error answered after an `ack` means nothing was applied and nothing will be: the SDK drops what it stored. If the window closes or reloads, or the site aborts, after an `ack`, the SDK answers `{ requestId }`: the transaction may have been sent, and `getOperationsStatus` tells.

`getOperationsStatus(requestId)` is answered by the SDK, without a window. A `requestId` it has no record of is `-6`, `reason: "unknown-request-id"`.

A request can take effect in two ways: through one of the wallet's envelopes, or through the authorization being used in some other transaction. Each is judged on its own answers, at their own latest ledger:

| | Success | Possible | Ruled out | Lost |
|---|---|---|---|---|
| Envelopes, `getTransaction` for each hash | One `SUCCESS` (its hash) | None seen and one can still be applied: the next ledger after the answers' `latestLedger` is before `maxLedger` | Every one failed on the ledger, or none can be applied any more (with the hash of one that failed, if any) | Not seen, and the RPC's `oldestLedger` is after `firstLedger` |
| Authorization, `getLedgerEntries` with `nonceKey`, L its `latestLedger` | The entry is there | Not there, `L <= expirationLedger` | Not there, `expirationLedger < L <= conclusiveUntilLedger` | Not there, `L > conclusiveUntilLedger` |

Together: any success is `success` (the envelope's first, its hash being certain); otherwise any possible is `pending`; otherwise any lost is `-6`, `reason: "outcome-unknown"`; otherwise `failed`, with the hash of the envelope that failed when there is one. As for an envelope's verdict when one failed and another was not seen: that is taken as possible while one can still be applied, lost once the RPC no longer keeps `firstLedger`, ruled out otherwise.

When the authorization's entry is there, `txHash` is the transaction of ledger `lastModifiedLedgerSeq` (`getTransactions` from that ledger, pages of 200, at most 10) whose status is `SUCCESS` and whose `envelopeXdr`, decoded, contains the authorization's bytes. Not found: `success` without `txHash`.

A request without an `authorization` is judged by its envelopes alone. A call can succeed without using an authorization it carries, so for one with an authorization neither kind of evidence is enough alone.

An RPC that cannot be reached, or answers what cannot be read (`latestLedger` and `oldestLedger` above zero, the oldest no later than the latest), gives `-2`, `reason: "rpc-unavailable"`.

## What else can happen

Each window serves one request; a second `request` is ignored. Messages from any other origin or window, for another `id`, or not of this protocol are ignored. Unknown fields are ignored.

| What happens | Answer |
|---|---|
| The browser blocks the window | `-1 popup-blocked` |
| No `ready` within 15 seconds | The SDK closes the window: `-1 wallet-unreachable` |
| The window closes before `ready` | `-1 wallet-unreachable` |
| The person closes the window (`closing`, or seen closed) | `-4 popup-closed` |
| The person reloads the window | The request is lost and not sent again: `-4 popup-closed` |
| `submitOperations`: the window closes or reloads, or the site aborts, after an `ack` | `{ requestId }` |
| `submitOperations`: no `ack` within 15 seconds | Nothing is sent: `-1 site-unreachable` |
| The site aborts | `cancel` is sent, the window closed: `-1 aborted` |
| The request sits in the window for 5 minutes | The wallet answers `-1 timeout` |
| A prepared window gets no request for 60 seconds | The wallet closes it |
