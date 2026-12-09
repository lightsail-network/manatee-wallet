# The popup protocol

How [`@lightsail-network/manatee-wallet-sdk`](../README.md) and the wallet's `/connect` page talk. Read this to write another client, or a wallet that the same client can open. To use the SDK you don't need it.

The SDK and the wallet's `/connect` page talk with `postMessage`. Every message is plain JSON with `protocol: "stellar-wallet-popup"`. Nothing in it is specific to Manatee.

| From | `type` | Fields | Sent to |
|---|---|---|---|
| Wallet window | `ready` | `versions: [1]`, `wallet: { name, rdns, version }` | `"*"` |
| Site | `request` | `v: 1`, `id`, `method`, `params`, `sdk: { name, version }` | The wallet's origin |
| Wallet window | `event` | `id`, `event: "signed"`, `data: { signedTxXdr, txHash }` | The site's origin |
| Wallet window | `response` | `id`, and `result` or `error`, or both (a transaction sent that didn't succeed) | The site's origin |
| Site | `cancel` | `id` | The wallet's origin |
| Wallet window | `closing` | | The site's origin |

1. The SDK starts listening, then opens `<wallet>/connect` with `window.open`: a random window name, `popup,width=420,height=720`, and no `noopener`, so the window can answer through `window.opener`.
2. The wallet page loads and sends `ready` to its opener. It doesn't know the site yet, so it sends to `"*"`; the message carries nothing private.
3. The SDK checks that `event.origin` is the wallet's origin and `event.source` is the window it opened, then sends one `request`. `params` is `{}` for `getAddress`, `{ xdr, opts }` for `signTransaction` and `{ authEntry, opts }` for `signAuthEntry`.
4. The wallet checks `event.source === window.opener`, takes `event.origin` as the site (shown to the person in full; nothing the site says about itself is shown), and answers only to that origin.
5. The wallet sends `response` and closes the window. A refusal stays on screen until the person closes it. With `submit: true` the window shows the transaction being sent; the `response` goes out the moment the outcome is known. A success closes the window after a moment; any other outcome stays on screen until the person closes it.

Each window serves one request; a second `request` is ignored. Messages from any other origin or window, for another `id`, or not of this protocol are ignored. Unknown fields are ignored.

| What happens | Answer |
|---|---|
| The browser blocks the window | `-1 popup-blocked` |
| No `ready` within 15 seconds | The SDK closes the window: `-1 wallet-unreachable` |
| The window closes before `ready` | `-1 wallet-unreachable` |
| The person closes the window (`closing`, or seen closed) | `-4 popup-closed` |
| The person reloads the window | The request is lost and not sent again: `-4 popup-closed` |
| The window closes after a `signed` event | `-1 outcome-unknown`, with `signedTxXdr`, `txHash` and `status: "unknown"` |
| `submit: true` and no final answer within 60 seconds of the network accepting it | The wallet answers `-2 outcome-unknown`, with the same fields |
| The site aborts | `cancel` is sent, the window closed: `-1 aborted` |
| The request sits in the window for 5 minutes | The wallet answers `-1 timeout` |
| A prepared window gets no request for 60 seconds | The wallet closes it |
