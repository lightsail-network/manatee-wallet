# Reference

Every method, option, outcome and reason of [`@lightsail-network/manatee-wallet-sdk`](../README.md). Start with the README; come here for the details.

`submitOperations`, `getOperationsStatus` and the error codes `-5` and `-6` come from the [SEP-43 pull request](https://github.com/stellar/stellar-protocol/pull/2081) that adds them; the rest is SEP-43 as it is.

- [The SDK itself](#the-sdk-itself)
- [Methods](#methods)
- [Errors](#errors), with every `reason`
- [Cross-Origin-Opener-Policy](#cross-origin-opener-policy)
- [The popup protocol](protocol.md), for writing another client or another wallet

## The SDK itself

- No runtime dependencies. It does not parse XDR.
- Its only network requests: `getOperationsStatus` asks the RPC about a `submitOperations` request, with `getTransaction`, `getLedgerEntries` and `getTransactions` (see [`rpcUrl`](#new-manateewallet-network-)). Nothing else is sent anywhere but to the wallet window.
- It keeps two things in your site's `localStorage`: the connected address, under the key `manatee-wallet-sdk`; and each `submitOperations` request under a key of its own, `manatee-wallet-sdk-operations:<wallet origin>:<requestId>`: the hashes its transaction may have, the ledgers it can be in, the account's authorization (the key of its nonce entry, its expiration ledger, and the ledger until which an absent nonce entry proves it unused), then its final status once learnt. Never the signed transaction. Past 50 requests per wallet, those with a final status go, oldest first; one without a final status is kept for the count, since SEP-43 asks to keep a `requestId` as long as the operations can still take effect. None older than 7 days; `disconnect()` doesn't remove them. If `localStorage` cannot store one (it is full), the SDK does not acknowledge the hand-over and the wallet sends nothing. A page without `localStorage` at all keeps them in memory for its life.
- The wallet's address is fixed in the code: `https://app.manateewallet.com` for Mainnet, `https://testnet.manateewallet.com` for Testnet.
- Every method resolves to its result or to `{ error }`. None of them throws.

## Methods

### `new ManateeWallet({ network })`

`network` is `"mainnet"` or `"testnet"`. Each network is a separate wallet site.

For working on the wallet itself, `walletUrl` points the SDK at a wallet running on your machine. It accepts `http://localhost:<port>` and `http://127.0.0.1:<port>` and nothing else:

```js
new ManateeWallet({ network: "testnet", walletUrl: "http://localhost:5173" });
```

`rpcUrl` is the RPC `getOperationsStatus` asks. Left out, it is the one the wallet itself uses: `https://rpc.lightsail.network` for Mainnet, `https://soroban-testnet.stellar.org` for Testnet. It must be an `https:` URL, or `http://localhost` or `http://127.0.0.1` on any port; anything else throws. With `walletUrl` there is no default: pass the RPC that wallet uses, or `getOperationsStatus` answers `-3`.

### `getAddress(opts?)`

```ts
getAddress(opts?: { signal?: AbortSignal }): Promise<{ address: string } | { error }>
```

`address` is the account the person acts as. For a Manatee wallet it is a contract address (`C...`). Use it in contract calls, for balances, and as `opts.address`.

The first call opens the wallet, where the person agrees to share the address. The answer is remembered on your site; later calls return it at once without a window, until `disconnect()`. Connecting gives your site nothing else: every request after it is shown and confirmed on its own. `getAddress` is not proof that the person holds the account; for that, use SEP-45 through `signAuthEntry`.

### `signTransaction(xdr, opts?)`

Not offered: it always answers `-5`, `reason: "unsupported-method"`, without a window. As SEP-43 says, a contract account cannot sign a transaction. Use [`submitOperations`](#submitoperationsoperations-opts) to have the wallet send your call, or [`signAuthEntry`](#signauthentryauthentry-opts) when you send the transaction yourself.

### `signAuthEntry(authEntry, opts?)`

```ts
signAuthEntry(authEntry: string, opts?: {
  networkPassphrase?: string;
  address?: string;
  signal?: AbortSignal;
}): Promise<{ signedAuthEntry: string; signerAddress: string } | { error }>
```

For when your own account or relayer pays. As in SEP-43, hand over the entry's preimage: the base64 XDR of a `HashIdPreimage` for Soroban authorization, which holds the network, the nonce, the expiration, the whole invocation and, for `ADDRESS_V2` credentials, the address. For a contract account, `signedAuthEntry` is the base64 XDR of the `ScVal` to put in the entry's `credentials.signature`; `signerAddress` is the C address. (A `G...` account wallet returns the 64-byte signature, as SEP-43 says.)

- The credentials must be address credentials for `address`.
- You set `signatureExpirationLedger`, in the entry and in the preimage, before asking. Manatee refuses one that has passed (`-3`, `reason: "expired"`) or that is more than 720 ledgers ahead, about an hour (`-3`, `reason: "expiry-too-long"`).
- A whole `SorobanAuthorizationEntry` instead of a preimage answers `-3`, `reason: "invalid-xdr"`.
- The signed entry works for whoever holds it until it expires.

```js
import { buildAuthorizationEntryPreimage, Networks, xdr } from "@stellar/stellar-sdk";

const sim = await rpc.simulateTransaction(tx); // tx: the same call, your own account as the source
const entry = sim.result.auth[0];

// About ten minutes.
const expiry = sim.latestLedger + 120;
const preimage = buildAuthorizationEntryPreimage(entry, expiry, Networks.TESTNET);

const { signedAuthEntry, error } = await wallet.signAuthEntry(preimage.toXDR("base64"), {
  address,
  networkPassphrase: Networks.TESTNET,
});

if (!error) {
  // A contract account answers with the signature value itself.
  const credentials = entry.credentials.addressV2 ?? entry.credentials.address;
  credentials.signatureExpirationLedger = expiry;
  credentials.signature = xdr.ScVal.fromXDR(signedAuthEntry, "base64");
}
```

Don't pass the answer to stellar-sdk's `authorizeEntry` as raw signature bytes: it would treat them as an Ed25519 signature. (In stellar-sdk 17.4 its signing callback can return `{ signatureScVal }` instead.)

Then, in this order:

1. Put the signed entry back into the operation.
2. **Simulate again**, with `authMode: "enforce"`. The first simulation ran without the signature, so it did not count what checking the signature reads and costs.
3. Build the transaction from that second result, sign it with your source, and send it.

SEP-45 web authentication works the same way: hand the preimage of the user's entry to `signAuthEntry`.

### `submitOperations(operations, opts?)`

```ts
submitOperations(operations: string[], opts?: {
  networkPassphrase?: string;
  address?: string;
  memo?: string;          // base64 XDR of a Memo
  preconditions?: string; // base64 XDR of a Preconditions
  requestId?: string;     // your own id for this request, 1 to 128 characters
  signal?: AbortSignal;
}): Promise<{ requestId: string } | { error }>
```

Hand over the operations alone, each the base64 XDR of an `Operation`, with no transaction around them. The wallet builds the transaction, signs it and sends it. It answers with `requestId` as soon as the network has taken the transaction; it does not wait for a ledger. Ask [`getOperationsStatus`](#getoperationsstatusrequestid-opts) for the outcome.

```js
import { Contract, Networks } from "@stellar/stellar-sdk";

const operation = new Contract(contractId).call("transfer", ...args);

const { requestId, error } = await wallet.submitOperations([operation.toXDR("base64")], {
  address,
  networkPassphrase: Networks.TESTNET,
});
```

- `requestId`: give your own to be safe against a lost answer (a reload while the person confirms): one still remembered on your site answers `-3`, `reason: "duplicate-request-id"`, without a window, so the same request cannot be sent twice. Left out, the SDK makes a random one. A request that ended with an error does not use up its `requestId`.
- Before each envelope goes out, the wallet hands your page what identifies it (its hashes, the ledgers it can be in, the account's authorization; never the signed transaction), and sends it only once the SDK has stored that. So once the wallet may have sent it, a window that closes or reloads, or an abort, still answers `{ requestId }`: ask the status.
- An error means nothing was applied and nothing will be.

What Manatee accepts:

- Exactly one operation: an `InvokeHostFunction` that calls a contract, with no source of its own. More than one operation, or another kind, answers `-5`, `reason: "unsupported-option"`.
- No memo, or `MEMO_NONE`. That is the network's rule for any transaction that calls a contract.
- Preconditions: a time range and a ledger range only. The wallet may narrow them, never widen them.
- Authorization entries may be left out: the wallet records and signs the ones for `address` itself. An entry already signed by any address answers `-5`, `reason: "unsupported-option"`; an entry with source-account credentials, `-3`, `reason: "invalid-transaction"`.

The wallet's own account pays the fee. Manatee sets the sequence number, the fee (from its own simulation) and the resources, and signs the authorization entries for `address` with its own nonce, valid for 60 ledgers at most and never past your ledger range. So you don't need to load an account or simulate first.

The person sees the call and the fee in the window. Whatever the fee is, they can go ahead with it: when the account that pays has too little XLM, they top it up in the window first, and if they can't, the answer is `-1`, `reason: "insufficient-fee-balance"`. If the wallet cannot reach your page before sending (no acknowledgement within 15 seconds, or your page could not store the hand-over) it sends nothing and answers `-1`, `reason: "site-unreachable"`.

### `getOperationsStatus(requestId, opts?)`

```ts
getOperationsStatus(requestId: string, opts?: { signal?: AbortSignal }): Promise<{
  status: "pending" | "success" | "failed";
  txHash?: string; // only with a final status
} | { error }>
```

Answered by the SDK, never with a window, from what it stored for `requestId` and the RPC, at most 15 seconds a request.

| Answer | What it means |
|---|---|
| `status: "pending"` | The operations may still take effect. Ask again later |
| `status: "success"`, `txHash` | They took effect; `txHash` is the transaction that applied them |
| `status: "success"`, no `txHash` | They took effect; the transaction could not be found |
| `status: "failed"`, `txHash` | The wallet's transaction failed on the ledger, and the operations can no longer take effect. The fee was spent; nothing else took effect |
| `status: "failed"`, no `txHash` | It never got to the ledger and no longer can |
| `-6`, `reason: "unknown-request-id"` | The SDK has no record of this `requestId` on this site (another browser, site data cleared, older than 7 days). It is not `failed`: don't try again on that alone |
| `-6`, `reason: "outcome-unknown"` | The RPC can no longer tell. It is not `failed` |
| `-2`, `reason: "rpc-unavailable"` | The RPC could not be reached, or sent an answer the SDK cannot read. Ask again later |

`failed` is given only when the operations cannot take effect any more, so it is safe to try again.

The account's authorization of the call is signed over the call, a nonce and an expiration ledger, not over the transaction. A transaction that fails on the ledger does not use it up, so anyone who has it can still use it, in a transaction of their own, until it expires. So the operations can take effect in two ways, and the SDK looks at both:

| | Success | Possible | Ruled out | Lost |
|---|---|---|---|---|
| The wallet's transactions (`getTransaction`) | One succeeded | One can still get onto the ledger | None did or can; one may have failed on the ledger | The RPC no longer keeps the ledgers they could be in |
| The authorization (`getLedgerEntries`) | Its nonce entry is on the ledger: it was used | Not used, and it can still be | Not used, expired, and asked while the ledger would still show a use | Asked too late to tell |

Any success is `success`; otherwise any possible is `pending` (after a failure on the ledger, until the authorization expires, a few minutes); otherwise any lost is `outcome-unknown`; otherwise `failed`, with `txHash` when the wallet's transaction failed on the ledger. "Too late" is about an hour on Testnet and a day on Mainnet after the transaction could first be sent.

When the authorization was used, `txHash` is the transaction of that entry's ledger that succeeded and carries the authorization (`getTransactions`); when it cannot be found, there is no `txHash`.

A call that needs nothing from the account (only the fee) has no authorization: its status comes from the wallet's transactions alone.

A final status is kept on your site and answered from there, without a request.

If your page sends a Content-Security-Policy, allow the RPC in `connect-src`, for example `connect-src https://soroban-testnet.stellar.org`.

### `getNetwork()`

Answered by the SDK, without a window: `{ network: "TESTNET", networkPassphrase: "Test SDF Network ; September 2015" }`, or `"PUBLIC"` and the public passphrase for Mainnet. A request whose `networkPassphrase` is another network's answers `-3`, `reason: "network-mismatch"`, also without a window.

### `signMessage(message, opts?)`

A contract account has no message signature yet. It always answers `-5`, `reason: "unsupported-method"`, without a window.

### `prepare()`

Opens the wallet window now and returns an object with the same methods plus `close()`. `getOperationsStatus` on it leaves the window alone, like `getNetwork`. Its first request goes through that window; later ones open a new window. It counts as the one request in flight until it is used or closed. The wallet closes a window that gets no request within 60 seconds.

A first request the SDK turns down itself, before sending anything (a network mismatch, XDR that is not base64, an option of the wrong type, a `submitOperations` `requestId` already used, a signal already aborted, `signTransaction` or `signMessage`), also uses up the window: the SDK closes it and the wallet is free for the next request.

On phones the window is a new tab and your page waits in the background. Prefer building the request before the click to doing network work after `prepare()`.

### `disconnect()`

Forgets the connected address on your site. The wallet keeps no list of connected sites.

### `signal`

Every method takes an `AbortSignal`. Aborting sends `cancel` to the wallet, closes the window and answers `-1`, `reason: "aborted"`. A signal that is already aborted answers at once, without a window; on a window opened by `prepare()`, it closes that window. Once the wallet may have sent a `submitOperations` request it can no longer be called back: you get `{ requestId }`, the window stays open to finish sending it, and `getOperationsStatus` tells. On `getOperationsStatus`, aborting stops the request to the RPC and answers `-1`, `reason: "aborted"`.

### One request at a time

The SDK keeps one request open at a time. Another request meanwhile answers `-3`, `reason: "busy"`. Each request gets its own window, from its own click.

## Errors

As in SEP-43, methods don't throw. Look at `error`:

```ts
interface WalletError {
  code: number;     // what kind of problem
  message: string;  // for people; may be translated
  ext?: string[];   // more for people
  reason?: string;  // for programs: which problem; never translated
}
```

```js
const { error } = await wallet.submitOperations(operations, opts);

if (error) {
  // The person said no.
  if (error.code === -4) return;

  // The browser blocked the window: ask again from a click.
  if (error.reason === "popup-blocked") return showContinueButton();

  report(error.code, error.reason);
}
```

| code | What happened | What to do |
|---|---|---|
| `-1` | The wallet or its window | Show a button, ask again |
| `-2` | The network | Try again later |
| `-3` | The request can't be accepted | Fix the request |
| `-4` | The person said no | Stop; don't retry on your own |
| `-5` | This wallet doesn't do that | Take another path |
| `-6` | The wallet can't answer for this `requestId` | Don't take it as failed |

`-5` and `-6` come from the SEP-43 pull request. `reason` is Manatee's own addition: other wallets won't send it. SEP-43's `message` and `ext` are written for people and may be translated, so don't branch on them; branch on `code` and `reason`.

| `reason` | code | When | What to do |
|---|---|---|---|
| `user-rejected` | -4 | The person declined | Stop, don't report an error |
| `popup-closed` | -4 | The person closed the window | Stop |
| `unsupported-method` | -5 | The method isn't available: `signTransaction`, `signMessage` | Take another path |
| `unsupported-option` | -5 | What you ask isn't available, e.g. more than one operation | Leave it out |
| `network-mismatch` | -3 | The request is for another network | Switch networks |
| `address-mismatch` | -3 | The wallet on this device holds another account | Connect again (the SDK forgets the address) |
| `invalid-xdr` | -3 | The XDR can't be read, or isn't the kind asked for (a whole entry instead of a preimage) | Fix the request |
| `invalid-transaction` | -3 | The operations aren't ones the wallet accepts (see `submitOperations`) | Fix the request |
| `foreign-authorization` | -3 | The call needs another address's authorization, or source-account authorization | Use `signAuthEntry` for multi-party transactions |
| `forbidden-invocation` | -3 | The call reaches the wallet's own account or the contracts it depends on | Only the wallet can do that |
| `expiry-too-long` | -3 | The expiration is past the wallet's limit (Manatee: 720 ledgers) | Shorten it |
| `expired` | -3 | The time range or the expiration has passed | Build it again |
| `fee-limit` | -3 | The fee is over the wallet's limit (Manatee: 1 XLM over the fee it showed) | Tell the person |
| `simulation-failed` | -3 | The call would fail; `ext` has the details | Treat it as a contract error |
| `busy` | -3 | Another request is still open | Wait for it |
| `duplicate-request-id` | -3 | `submitOperations`: the `requestId` was already used on this site | Ask its status instead |
| `unknown-request-id` | -6 | `getOperationsStatus`: no record of the `requestId` on this site | Don't take it as failed |
| `rpc-unavailable` | -2 | The wallet can't reach the network, or `getOperationsStatus` can't reach the RPC | Try again later |
| `submission-failed` | -2 | `submitOperations`: the network turned the transaction down; `ext` has the result code | Nothing happened; you can retry |
| `outcome-unknown` | -6 | `getOperationsStatus`: the RPC can no longer tell | Don't take it as failed |
| `account-not-ready` | -1 | The wallet isn't set up or activated yet | Send the person to the wallet |
| `insufficient-fee-balance` | -1 | The account that pays has too little XLM | Send the person to the wallet |
| `popup-blocked` | -1 | The browser blocked the window | Show a button; ask again from its click |
| `wallet-unreachable` | -1 | The window never answered | Check your COOP header and the connection |
| `site-unreachable` | -1 | `submitOperations`: the wallet could not hand the transaction over to your page before sending it, so it sent nothing | You can ask again |
| `timeout` | -1 | The request sat in the window unanswered | You can ask again |
| `aborted` | -1 | Your page cancelled it | Nothing |
| `wallet-violation` | -1 | The wallet's answer broke the protocol | Report it to us |
| `internal-error` | -1 | Something went wrong in the wallet; `ext` has the details | Report it to us |

The SDK gives `busy`, `aborted`, `popup-blocked`, `popup-closed`, `wallet-unreachable`, `network-mismatch`, `invalid-xdr`, `wallet-violation`, `unsupported-method` (for `signTransaction` and `signMessage`), `duplicate-request-id`, and everything `getOperationsStatus` answers itself; the rest come from the wallet. A newer wallet may send a `reason` not listed here; fall back on `code`.

## Cross-Origin-Opener-Policy

If your page sends `Cross-Origin-Opener-Policy: same-origin`, the browser cuts the wallet window off from your page and no answer can come back; you get `reason: "wallet-unreachable"`. Use `same-origin-allow-popups`, or no COOP header. Your Content-Security-Policy needs nothing extra for the wallet window; for `getOperationsStatus` it must allow the RPC in `connect-src`.
