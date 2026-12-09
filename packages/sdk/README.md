# @lightsail-network/manatee-wallet-sdk

Connect a website to [Manatee Wallet](https://manateewallet.com), a Stellar wallet you open with a passkey.

The SDK has the [SEP-43](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0043.md) methods. Each request opens the wallet in its own window; the person confirms there with their passkey, and your page gets the answer.

It has no dependencies, makes no network requests, and keeps one thing on your site: the connected address.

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
const { address, sourceAccount, error } = await wallet.getAddress();
```

You get two addresses:

- `address` (`C...`) is the person's account. Use it in contract calls and for balances.
- `sourceAccount` (`G...`) pays the fees. Use it as the source of the transactions you ask the wallet to sign, and for nothing else: don't show it, and don't send assets to it.

The answer is remembered on your site, so later calls return at once without a window, until `wallet.disconnect()`. Connecting gives your site nothing but the address: every request after it is shown to the person and confirmed on its own.

## Ask for a contract call

Put one contract call in a transaction whose source is `sourceAccount`, and hand it to `signTransaction`:

```js
import { Account, Contract, Networks, TransactionBuilder } from "@stellar/stellar-sdk";

const call = new Contract(contractId).call("transfer", ...args);

// The sequence number and the fee are placeholders: Manatee sets both.
const tx = new TransactionBuilder(new Account(sourceAccount, "0"), {
  fee: "0",
  networkPassphrase: Networks.TESTNET,
}).addOperation(call).setTimeout(300).build();

const { signedTxXdr, error } = await wallet.signTransaction(tx.toXDR(), { address });
```

Manatee keeps your call exactly as it is and fills in the rest itself: the sequence number, the fee, the resources and its own signature. So you don't need to load the account or simulate first. (A fully prepared transaction works too, and is what other wallets need.)

What comes back is ready to send, and it is not the transaction you built:

- Take the hash and the sequence number from `signedTxXdr`. Don't change it, and don't simulate it again.
- Send it right away. If the network answers `txBadSeq`, nothing happened: ask again.

Or let the wallet send it, with `{ address, submit: true }`. It answers once the transaction is on the ledger: no `error` means it succeeded, and `txHash` is the transaction. An `error` that comes with `status: "unknown"` means it may still have taken effect: look `txHash` up before doing anything again.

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
  const xdr = await buildTransaction();
  const result = await pending.signTransaction(xdr, { address });
});
```

A request that does not start from a click (the second step of a flow, say) may still open. If the browser blocks it you get `reason: "popup-blocked"`: show a button and ask again from its click.

## Errors

Methods never throw. Check `error`:

```js
const { error } = await wallet.signTransaction(xdr, { address });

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

`code` says what kind of problem it was and `reason` says which one, in a fixed word a program can check. `message` is for people and may be translated, so don't branch on it. `-5` is not in SEP-43 yet: we are proposing it. `reason` is Manatee's own addition. Other wallets won't send either.

The reasons most sites handle:

| `reason` | What to do |
|---|---|
| `user-rejected`, `popup-closed` | Stop; it is not an error |
| `popup-blocked` | Show a button; ask again from its click |
| `simulation-failed` | The call would fail; `ext` says why |
| `address-mismatch` | The wallet on this device is another account: connect again |
| `outcome-unknown` | With `submit: true`: look `txHash` up before doing it again |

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
