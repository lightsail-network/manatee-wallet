# Reference

Every method, option, outcome and reason of [`@lightsail-network/manatee-wallet-sdk`](../README.md). Start with the README; come here for the details.

- [The SDK itself](#the-sdk-itself)
- [Methods](#methods)
- [What a wallet may change in a transaction](#what-a-wallet-may-change-in-a-transaction)
- [Errors](#errors), with every `reason`
- [Cross-Origin-Opener-Policy](#cross-origin-opener-policy)
- [The popup protocol](protocol.md), for writing another client or another wallet

## The SDK itself

- No runtime dependencies. It does not parse XDR.
- It makes no network requests.
- It keeps one thing: the connected address, in your site's `localStorage` under the key `manatee-wallet-sdk`.
- The wallet's address is fixed in the code: `https://app.manateewallet.com` for Mainnet, `https://testnet.manateewallet.com` for Testnet.
- Every method resolves to its result or to `{ error }`. None of them throws.

## Methods

### `new ManateeWallet({ network })`

`network` is `"mainnet"` or `"testnet"`. Each network is a separate wallet site.

For working on the wallet itself, `walletUrl` points the SDK at a wallet running on your machine. It accepts `http://localhost:<port>` and `http://127.0.0.1:<port>` and nothing else:

```js
new ManateeWallet({ network: "testnet", walletUrl: "http://localhost:5173" });
```

### `getAddress(opts?)`

```ts
getAddress(opts?: { signal?: AbortSignal }): Promise<{ address: string; sourceAccount?: string } | { error }>
```

- `address`: the account the person acts as. For a Manatee wallet it is a contract address (`C...`). Use it in contract calls, for balances, and as `opts.address`.
- `sourceAccount`: a `G...` account that pays the fee and signs the envelope for `address`. Use it as the source of transactions you hand to `signTransaction`. It is not a payment address: don't show it, and don't send assets to it.

The first call opens the wallet, where the person agrees to share the address. The answer is remembered on your site; later calls return it at once without a window, until `disconnect()`. Connecting gives your site nothing else: every request after it is shown and confirmed on its own. `getAddress` is not proof that the person holds the account; for that, use SEP-45 through `signAuthEntry`.

### `signTransaction(xdr, opts?)`

```ts
signTransaction(xdr: string, opts?: {
  networkPassphrase?: string; // must be this wallet's network; filled in when left out
  address?: string;           // filled in with the connected address when left out
  submit?: boolean;           // the wallet sends it (default false)
  submitUrl?: string;         // not supported: -5
  signal?: AbortSignal;
}): Promise<{
  signedTxXdr: string;
  signerAddress: string;  // always address, never sourceAccount
  // With submit: true
  txHash?: string;
  status?: "success";
} | { error }>
```

Hand over one contract call in a transaction whose source is `sourceAccount`. A fully prepared transaction (sequence number read, simulated, assembled) always works. With Manatee you can skip the preparation:

```js
import { Account, Contract, Networks, TransactionBuilder } from "@stellar/stellar-sdk";

const call = new Contract(contractId).call("transfer", ...args);

// The sequence number and the fee are placeholders: Manatee sets both.
const tx = new TransactionBuilder(new Account(sourceAccount, "0"), {
  fee: "0",
  networkPassphrase: Networks.TESTNET,
}).addOperation(call).setTimeout(300).build();

const result = await wallet.signTransaction(tx.toXDR(), {
  address,
  networkPassphrase: Networks.TESTNET,
  submit: false,
});
```

With Manatee you don't need to load the account or simulate first: it sets everything except the call itself (see [What a wallet may change](#what-a-wallet-may-change-in-a-transaction)). Simulate before the click only if you want to catch errors early; Manatee does not use your simulation. Code meant for any wallet should still hand over a fully prepared transaction; Manatee accepts that too.

With `submit: false` (the default) you get back a transaction that is ready to send. **Send it right away.** Its sequence number belongs to an account the wallet also uses; if that number is used elsewhere first, the network rejects the transaction with `txBadSeq`, nothing has happened, and you can ask again.

With `submit: true` the wallet sends it and waits for the outcome on the ledger, up to 60 seconds after the network accepts it. **No `error` means it succeeded.**

| Outcome | Answer | What it means |
|---|---|---|
| Succeeded | No `error`. `status: "success"`, `txHash`, `signedTxXdr` | The call took effect. Look `txHash` up for what it returned |
| Failed on the ledger | `-2`, `reason: "transaction-failed"`, result codes and diagnostics in `ext`. Also `status: "failed"`, `txHash`, `signedTxXdr` | The fee was spent; nothing else took effect. Find out why before trying again |
| Refused when sent | `-2`, `reason: "submission-failed"`, the result code in `ext` | Nothing happened; you can retry |
| Expired before it landed | `-2`, `reason: "transaction-expired"` | Nothing happened; you can retry |
| No final answer | `reason: "outcome-unknown"`. Also `status: "unknown"`, `txHash`, `signedTxXdr` | It may have taken effect, or still may. Look the hash up before doing it again |

`outcome-unknown` has code `-2` when the wallet got no final answer within 60 seconds, and `-1` when the window closed or crashed while it waited: before sending, the wallet hands the signed transaction and its hash to your page, so you get them either way. Look the hash up until you find it or the transaction's time range has passed. You can also send the same transaction again: same hash, it can take effect once at most.

```js
import { Networks } from "@stellar/stellar-sdk";

const { error, status, txHash } = await wallet.signTransaction(tx.toXDR(), {
  address,
  networkPassphrase: Networks.TESTNET,
  submit: true,
});

if (!error) {
  // On the ledger, succeeded: txHash is the transaction.
} else if (status === "unknown") {
  // Look txHash up before doing anything again.
}
```

If you need the hash the moment the network accepts the transaction, use `submit: false` and send it yourself.

What Manatee accepts:

- A plain transaction envelope (not a fee bump) with no signatures.
- Source equal to `sourceAccount`.
- Exactly one `InvokeHostFunction` operation that calls a contract, with no source of its own. Contract creation and upload are refused.
- Preconditions: a time range and a ledger range only.
- No memo and no muxed source. That is the network's rule for any transaction that calls a contract, not Manatee's.
- A transaction whose source is another account answers `-5`, `reason: "unsupported-source"`: use `signAuthEntry` instead.

### What a wallet may change in a transaction

When a contract-account wallet signs a transaction whose source is its `sourceAccount`, the protocol fixes what it must keep and what it may change. What Manatee does is in the last column.

| Field | Any wallet | Manatee |
|---|---|---|
| The call: contract, function, arguments | Must not change it | Keeps it byte for byte |
| Number and type of operations | Must not change them | Keeps them |
| Source | Must not change it | Keeps it |
| Sequence number | May set it | Sets it: reads its account's current number |
| Fee | May set it | Sets it from its own simulation, up to its limit (1 XLM) |
| Footprint, resources, resource fee (`sorobanData`) | May set them; a contract account has to, after signing | Sets them from its own simulation with the signature in place |
| Authorization entries for `address` | May fill in or replace them | Records them again and signs them (its own nonce; valid for 60 ledgers) |
| Authorization entries for other addresses | | Refused: `-3`, `reason: "foreign-authorization"`; use `signAuthEntry` |
| Time range | May only tighten it | Moves `maxTime` no later, or adds one |
| Ledger range | May only tighten it | Adds a `maxLedger` no later than its authorization expires |
| Envelope signature | Adds its own | Adds its own |

Whatever the wallet, treat the returned `signedTxXdr` as the truth. After a successful `signTransaction`:

- The call is byte for byte the one you handed over; the source is `sourceAccount`; there is one operation.
- `maxTime` is no later than yours.
- With Manatee: it has just simulated the transaction with its signatures in place, and the resources and fee come from that simulation.
- It is fully signed. Send it as it is: don't change it, and don't simulate it again.
- Take the hash, time range and sequence number from `signedTxXdr`, not from what you built.

Because Manatee sets the sequence number, fee and resources, you can build the transaction in the click without any network request: source `sourceAccount`, sequence `"0"`, fee `"0"`, one contract call, a time range. That is Manatee's behaviour, not something the protocol promises; for other wallets, prepare the transaction as usual.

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

### `getNetwork()`

Answered by the SDK, without a window: `{ network: "TESTNET", networkPassphrase: "Test SDF Network ; September 2015" }`, or `"PUBLIC"` and the public passphrase for Mainnet. A request whose `networkPassphrase` is another network's answers `-3`, `reason: "network-mismatch"`, also without a window.

### `signMessage(message, opts?)`

A contract account has no message signature yet. It always answers `-5`, `reason: "unsupported-method"`, without a window.

### `prepare()`

Opens the wallet window now and returns an object with the same methods plus `close()`. Its first request goes through that window; later ones open a new window. It counts as the one request in flight until it is used or closed. The wallet closes a window that gets no request within 60 seconds.

A first request the SDK turns down itself, before sending anything (a network mismatch, XDR that is not base64, an option of the wrong type, a signal already aborted, or `signMessage`), also uses up the window: the SDK closes it and the wallet is free for the next request.

On phones the window is a new tab and your page waits in the background. Prefer building the request before the click to doing network work after `prepare()`.

### `disconnect()`

Forgets the connected address on your site. The wallet keeps no list of connected sites.

### `signal`

Every method takes an `AbortSignal`. Aborting sends `cancel` to the wallet, closes the window and answers `-1`, `reason: "aborted"`. A signal that is already aborted answers at once, without a window; on a window opened by `prepare()`, it closes that window. Once the wallet has handed over a signed transaction it can no longer be called back: you get `-1`, `reason: "outcome-unknown"` with the transaction and its hash, and the window stays open to finish sending it.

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
const { error } = await wallet.signTransaction(xdr, opts);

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
| `-5` | This wallet doesn't do that **(proposed)** | Take another path |

**`-5` is a proposed addition to SEP-43, and `reason` is Manatee's own: neither is in SEP-43.** Other wallets won't send them. SEP-43's `message` and `ext` are written for people and may be translated, so don't branch on them; branch on `code` and `reason`.

| `reason` | code | When | What to do |
|---|---|---|---|
| `user-rejected` | -4 | The person declined | Stop, don't report an error |
| `popup-closed` | -4 | The person closed the window | Stop |
| `unsupported-method` | -5 | The method isn't available, e.g. `signMessage` | Take another path |
| `unsupported-option` | -5 | An option isn't available, e.g. `submitUrl` | Leave the option out |
| `unsupported-source` | -5 | The transaction's source isn't `sourceAccount` | Use `sourceAccount`, or `signAuthEntry` |
| `network-mismatch` | -3 | The request is for another network | Switch networks |
| `address-mismatch` | -3 | The wallet on this device holds another account | Connect again (the SDK forgets the address) |
| `invalid-xdr` | -3 | The XDR can't be read, or isn't the kind asked for (a whole entry instead of a preimage) | Fix the request |
| `invalid-transaction` | -3 | The transaction isn't one the wallet accepts (see above) | Fix the request |
| `foreign-authorization` | -3 | The call needs another address's authorization, or source-account authorization | Use `signAuthEntry` for multi-party transactions |
| `forbidden-invocation` | -3 | The call reaches the wallet's own account or the contracts it depends on | Only the wallet can do that |
| `expiry-too-long` | -3 | The expiration is past the wallet's limit (Manatee: 720 ledgers) | Shorten it |
| `expired` | -3 | The time range or the expiration has passed | Build it again |
| `fee-limit` | -3 | The fee is over the wallet's limit | Tell the person |
| `simulation-failed` | -3 | The call would fail; `ext` has the details | Treat it as a contract error |
| `busy` | -3 | Another request is still open | Wait for it |
| `rpc-unavailable` | -2 | The wallet can't reach the network | Try again later |
| `submission-failed` | -2 | `submit: true`: the network turned the transaction down; `ext` has the result code | Nothing happened; you can retry |
| `transaction-failed` | -2 | `submit: true`: the transaction is on the ledger and failed; `ext` has the result codes and diagnostics | The fee was spent, nothing else took effect. Don't send it again as it is |
| `transaction-expired` | -2 | `submit: true`: the transaction's time range passed before it landed | Nothing happened; you can retry |
| `outcome-unknown` | -2, -1 | `submit: true`: no final answer within 60 seconds (-2), or the window went away while it waited (-1). Comes with `txHash` and `signedTxXdr` | Look the hash up before doing it again |
| `account-not-ready` | -1 | The wallet isn't set up or activated yet | Send the person to the wallet |
| `insufficient-fee-balance` | -1 | The account that pays has too little XLM | Send the person to the wallet |
| `popup-blocked` | -1 | The browser blocked the window | Show a button; ask again from its click |
| `wallet-unreachable` | -1 | The window never answered | Check your COOP header and the connection |
| `timeout` | -1 | The request sat in the window unanswered | You can ask again |
| `aborted` | -1 | Your page cancelled it | Nothing |
| `wallet-violation` | -1 | The wallet's answer broke the protocol | Report it to us |

The SDK gives `busy`, `aborted`, `popup-blocked`, `popup-closed`, `wallet-unreachable`, `network-mismatch`, `invalid-xdr`, `wallet-violation`, `unsupported-method` (for `signMessage`) and `outcome-unknown` with `-1` itself; the rest come from the wallet. A newer wallet may send a `reason` not listed here; fall back on `code`.

With `submit: true`, `transaction-failed` and `outcome-unknown` come with the transaction: `error` and `txHash`, `signedTxXdr`, `status` in the same answer.

## Cross-Origin-Opener-Policy

If your page sends `Cross-Origin-Opener-Policy: same-origin`, the browser cuts the wallet window off from your page and no answer can come back; you get `reason: "wallet-unreachable"`. Use `same-origin-allow-popups`, or no COOP header. Your Content-Security-Policy needs nothing extra.
