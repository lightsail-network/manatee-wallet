# The wallet app

The wallet's web app, in English, Spanish, Brazilian Portuguese, French, and Simplified and Traditional Chinese, and the page a site's request opens (`/connect`). Static files, no backend.

## Run it

Install the packages first, as [DEVELOPMENT.md](../DEVELOPMENT.md#run-it-locally) shows. Then, in `app/`:

```
# With a mock wallet behind the screens
npm run dev

# For real, against the local network
VITE_WALLET=real VITE_NETWORK=local npm run dev
```

With the real wallet, open `http://localhost:5173` in a browser whose password manager supports the WebAuthn PRF extension (iCloud Keychain or 1Password), create a wallet, and when it shows its Relay account address send it XLM from the local faucet:

```
../contracts/scripts/local-network.sh fund G...
```

To use testnet instead of the local network, run `VITE_WALLET=real VITE_NETWORK=testnet npm run dev` and fund the Relay account from `https://friendbot.stellar.org?addr=G...`. A wallet made this way keeps its passkey under `localhost` and opens only on that machine.

## Test it

```
npm run typecheck
npm test                     # unit tests
npm run test:browser         # the mock wallet in Chrome
npm run test:e2e             # the real wallet's code against the local network
npm run test:browser:local   # the real wallet in Chrome against the local network
```

The last two need the local network running (`make -C ../contracts local`).

## Receiving through the Relay account

Receive shows the smart account by default. Turn on **Sender needs a G address** for the Relay account’s address, QR code and copy button. The list below the address shows which assets it takes. Choose **Add an asset** there or in **Settings → Relay account** before receiving another listed asset.

Each added asset locks 0.5 XLM, reducing the available fee balance. Removing it in Settings moves any remaining balance to the wallet first, then releases the 0.5 XLM. Adding and removing use the Relay account’s signing key without a passkey prompt.

The wallet waits for 24 quiet ledgers (about two minutes) before moving funds in. It checks the account and the individual asset balances, so a payment to an issued asset also restarts the wait. Listed assets move in full. The Relay account keeps the XLM locked by the network plus 2 XLM for fees. As before, XLM moves when the excess after fees exceeds 0.1 XLM.

## Sending from the Relay account

Send and Review show the exchange name for [deposit accounts listed on the selected network](src/lib/exchanges.ts). For a listed G address, **Send to an exchange** stays on and a memo is required. Copy it from the exchange’s deposit page. For an M address based on a listed account, the switch starts on and can be changed. The wallet keeps the full M address, including its ID, and a separate memo is optional.

On Testnet, paste `GATESTEXCHANGEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEWLZ` into **To** to try the **Test** exchange. Use a sample memo such as `123456` and review the transfer without signing. This address has no known signing key. Never send real funds to it.

For other G addresses, the wallet checks the recipient’s [SEP-29 declaration](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0029.md) through the selected Stellar RPC. If `config.memo_required` is set to `1`, **To an exchange, or with a memo** starts on. Otherwise it starts off, including for other M addresses and when the lookup fails. The switch and memo remain optional for these addresses.

With the switch off, a send goes directly from the smart account. With it on, one passkey confirmation authorizes the transfer into the Relay account. On the first send of a listed asset through this account, the wallet adds the asset after confirmation and before the transfer. After it lands, the wallet reads the next sequence number and signs a classic payment with the session’s fee key. XLM going to a new account creates it. The memo goes on this second transaction. A decimal integer is a memo ID. Text and references with leading zeroes are preserved as entered.

The wallet saves the signed payment before submitting it. If the network does not answer, it checks the same payment again. If the first transfer lands but the classic payment fails or the app closes before signing it, the same automatic return applies. The wallet checks for funds on sign-in and while refreshing balances.

## Build for hosting

Each wallet is static assets on its own Cloudflare Worker, with no `workers.dev` address; the custom domain is added in the dashboard. A wallet's passkeys are bound to its domain, so it works only when served from there. A production build must name its wallet and network: a plain `npm run build` fails on purpose.

**Testnet wallet.** Worker `manatee-wallet-testnet`, custom domain `testnet.manateewallet.com`, deployed on every push to `main`.

```
bash app/scripts/build-for-cloudflare.sh testnet
npx wrangler deploy --config app/wrangler.testnet.jsonc
```

**Mainnet wallet.** Worker `manatee-wallet-mainnet`, custom domain `app.manateewallet.com`. It deploys from the `prod` branch only: a release is `git push origin main:prod`, a fast-forward of `main`.

```
bash app/scripts/build-for-cloudflare.sh mainnet
npx wrangler deploy --config app/wrangler.mainnet.jsonc
```

Both commands run from the repository root. The script installs, runs the unit tests and builds into `app/dist`, with its `_headers` and `_redirects`.
