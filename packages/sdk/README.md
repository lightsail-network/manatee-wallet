# @lightsail-network/manatee-wallet-sdk

Connect a website to [Manatee Wallet](https://manateewallet.com), a Stellar wallet you open with a passkey.

The SDK has the [SEP-43](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0043.md) methods. Each request opens the wallet in its own window; the person confirms there with their passkey, and your page gets the answer.

It has no dependencies. Its only network requests are `getOperationsStatus` asking the network's RPC about a `submitOperations` request (`getTransaction`, `getLedgerEntries`, `getTransactions`). It keeps two things on your site: the connected address, and for each `submitOperations` request what tells its outcome: the hashes of its transaction, the ledgers it can be in, and the account's authorization. Never the signed transaction.

Try every call against the testnet wallet at [manateewallet.com/developers](https://manateewallet.com/developers).

```sh
npm install @lightsail-network/manatee-wallet-sdk
```

## Connect

```js
import { ManateeWallet } from "@lightsail-network/manatee-wallet-sdk";

// Once, when your page loads. "mainnet" or "testnet".
const wallet = new ManateeWallet({ network: "testnet" });

// In a click handler.
const { address, error } = await wallet.getAddress();
```

`address` (`C...`) is the person's account. Use it in contract calls and for balances.

The answer is remembered on your site, so later calls return at once without a window, until `wallet.disconnect()`. Connecting gives your site nothing but the address: every request after it is shown to the person and confirmed on its own.

## Ask for a contract call

`submitOperations`, `getOperationsStatus` and the error codes `-5` and `-6` come from the [SEP-43 pull request](https://github.com/stellar/stellar-protocol/pull/2081) that adds them.

Give the wallet one contract call, as an operation. The wallet builds the transaction around it, pays the fee, signs and sends it, and answers with a `requestId` as soon as the network has taken it:

```js
import { Contract } from "@stellar/stellar-sdk";

const operation = new Contract(contractId).call("transfer", ...args);

const { requestId, error } = await wallet.submitOperations([operation.toXDR("base64")], { address });
```

Then ask for the outcome, as often as you like. No window opens:

```js
const { status, txHash, error } = await wallet.getOperationsStatus(requestId);
```

- `pending`: it may still take effect. Ask again later. After a failure on the ledger this lasts until the account's authorization expires, a few minutes.
- `success`: it took effect. `txHash` is the transaction, when it can be found; it may be missing.
- `failed`: it did not take effect and never will, so it is safe to try again. With `txHash` when the wallet's transaction failed on the ledger.

You can pass your own `requestId` (`{ address, requestId: orderId }`); one still remembered on your site is refused with `reason: "duplicate-request-id"`, so a retry after a lost answer cannot send it twice. `-6` means the SDK cannot answer for that `requestId`: it doesn't know it (`reason: "unknown-request-id"`), or its outcome can no longer be learnt (`reason: "outcome-unknown"`). Neither is `failed`.

`getOperationsStatus` asks the network's RPC from your page: `https://rpc.lightsail.network` for Mainnet, `https://soroban-testnet.stellar.org` for Testnet, or `rpcUrl` if you pass one to `new ManateeWallet`. If your page has a Content-Security-Policy, allow that address in `connect-src`.

`signTransaction` answers `-5`: as SEP-43 says, a contract account cannot sign a transaction. Use `submitOperations`, or `signAuthEntry` below when you send the transaction yourself.

## Ask for approval only

When your own account or a relayer pays, use `signAuthEntry`. As in SEP-43, you hand over the entry's preimage; a contract account answers with the signature value to put into the entry.

```js
import { buildAuthorizationEntryPreimage, Networks, xdr } from "@stellar/stellar-sdk";

const sim = await rpc.simulateTransaction(tx); // tx: the same call, your own account as the source
const entry = sim.result.auth[0];
const expiry = sim.latestLedger + 120; // about ten minutes; an hour at most
const preimage = buildAuthorizationEntryPreimage(entry, expiry, Networks.TESTNET);

const { signedAuthEntry, error } = await wallet.signAuthEntry(preimage.toXDR("base64"), { address });

if (!error) {
  const credentials = entry.credentials.addressV2 ?? entry.credentials.address;
  credentials.signatureExpirationLedger = expiry;
  credentials.signature = xdr.ScVal.fromXDR(signedAuthEntry, "base64");
}
```

Then simulate again with `authMode: "enforce"` and build the transaction from that second result: the first simulation ran without the signature, so it did not count what checking it costs.

## Call it from a click

Browsers only let a page open a window right after a click. Call the SDK straight from the click handler, with no `await` before it.

If you have to wait for something first, open the window at once with `prepare()` and make the request on what it returns:

```js
button.addEventListener("click", async () => {
  const pending = wallet.prepare();
  const operation = await buildOperation();
  const result = await pending.submitOperations([operation], { address });
});
```

A request that does not start from a click (the second step of a flow, say) may still open. If the browser blocks it you get `reason: "popup-blocked"`: show a button and ask again from its click.

## Errors

Methods never throw. Check `error`:

```js
const { error } = await wallet.submitOperations([operation], { address });

if (error) {
  if (error.code === -4) return; // the person said no
  if (error.reason === "popup-blocked") return showContinueButton();
  report(error.code, error.reason);
}
```

| `code` | What happened | What to do |
|---|---|---|
| `-1` | The wallet or its window | Show a button, ask again |
| `-2` | The network | Try again later |
| `-3` | The request can't be accepted | Fix the request |
| `-4` | The person said no | Stop |
| `-5` | This wallet doesn't do that | Take another path |
| `-6` | The wallet can't answer for this `requestId` | Don't take it as failed |

`code` says what kind of problem it was and `reason` says which one, in a fixed word a program can check. `message` is for people and may be translated, so don't branch on it. `-5` and `-6` come from the SEP-43 pull request. `reason` is Manatee's own addition: other wallets won't send it.

The reasons most sites handle:

| `reason` | What to do |
|---|---|
| `user-rejected`, `popup-closed` | Stop; it is not an error |
| `popup-blocked` | Show a button; ask again from its click |
| `simulation-failed` | The call would fail; `ext` says why |
| `address-mismatch` | The wallet on this device is another account: connect again |
| `unknown-request-id`, `outcome-unknown` | From `getOperationsStatus` (`-6`): the SDK cannot tell how it went. Don't take it as failed |

## What it does not do

- Only contract calls: no payments, trustlines or other classic operations.
- One call per request.
- No `signMessage` yet: it answers `-5`.
- No memo and no muxed source. That is the network's rule for a transaction that calls a contract.
- A page that sends `Cross-Origin-Opener-Policy: same-origin` cannot hear the wallet's answer. Use `same-origin-allow-popups`.

## More

- [Reference](https://github.com/lightsail-network/manatee-wallet/blob/main/packages/sdk/docs/reference.md): every method, option, outcome and reason, and what Manatee changes in a transaction.
- [The popup protocol](https://github.com/lightsail-network/manatee-wallet/blob/main/packages/sdk/docs/protocol.md): for writing another client, or another wallet.

## License

MIT
