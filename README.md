# Manatee Wallet

A passkey-only smart-account wallet for the Stellar network.

- Your XLM and the wallet's listed assets live in a Soroban smart account (a `C...` address). Every payment is confirmed with a passkey.
- Post-quantum by default: native ML-DSA passkeys where the password manager supports them (1Password today), otherwise P-256 passkeys with ML-DSA-87 post-quantum protection added. The recovery code is ML-DSA-87.
- No second wallet to connect. The built-in Relay account pays network fees. On Send, choose **To an exchange, or with a memo** to send XLM or a listed asset to a G or M address as a classic payment.
- A 24-word recovery code that works without the website, through an open-source recovery tool.
- Sites ask it for an address, to send a contract call, or for a signature, through a small SDK with the SEP-43 methods. Each request opens the wallet's own window, where it is shown and confirmed with a passkey.
- Static front end, no backend.

## What is where

| Directory | What is there |
|---|---|
| [spec](spec) | Data formats, key derivation and test vectors, for anyone who wants to implement recovery independently |
| [contracts](contracts) | The smart account and the five small contracts around it, with scripts to deploy them, keep them alive and run a local network |
| [packages/core](packages/core) | What the wallet and the recovery tool share and that needs no network: derivation, encodings, signing |
| [packages/chain](packages/chain) | What they share that talks to the network: RPC, transactions, the Relay account |
| [packages/sdk](packages/sdk) | What a site uses to ask the wallet for an address, to send a contract call, or for a signature: the SEP-43 methods over a popup window, published as `@lightsail-network/manatee-wallet-sdk` |
| [app](app) | The wallet's web app, and the page a site's request opens (`/connect`) |
| [recovery](recovery) | The recovery tool: one HTML file that works from disk |
| [site](site) | The landing page, the developers page, the post-quantum page and the Terms of Use |

## Development

[DEVELOPMENT.md](DEVELOPMENT.md) says how to run everything locally, how dependencies and CI are set up, how each part is released, and how to check the live wallet and recovery tool against this source. Deploying the contracts and keeping them alive is in [contracts/README.md](contracts/README.md). How the wallet receives and sends through the Relay account is in [app/README.md](app/README.md).

## License

[MIT](LICENSE)
