# Contracts

The on-chain part of Manatee Wallet. Interfaces and data formats are in [spec/formats.md](../spec/formats.md).

| Directory | Contract | What it does |
|---|---|---|
| `account` | Account | The smart account: a thin wrapper around OpenZeppelin `stellar-accounts` 0.8.0. One `batch` function changes it, and a batch can never remove or change the rule it was signed with, nor call that rule's policies |
| `mldsa-verifier` | ML-DSA verifier | Checks ML-DSA-44, 65 and 87 signatures for account signers. Stateless |
| `recovery-index` | Recovery index | Maps a lookup key, derived from a recovery code, to its account. Written once, with the lookup key's signature |
| `deployer` | Deployer | Creates an account at an address fixed by a one-time key, with the configuration that key signed |
| `webauthn-mldsa-verifier` | ML-DSA passkey verifier | Checks the signatures of passkeys that sign with ML-DSA-44, 65 or 87 (RFC 9964). Stateless |
| `key-registry` | Key registry | Keeps public keys under their SHA-256 hash, for keys too large to keep in a signer, such as an ML-DSA passkey's. Anyone can add one; nothing is replaced |
| `fixtures/threshold-policy` | none | Test fixture: OpenZeppelin's threshold policy. Not deployed by the wallet |
| `integration` | none | Tests that run the built Wasm files together |

P-256 passkey signatures are checked by OpenZeppelin's verifier: on mainnet the one OpenZeppelin deployed, on testnet our deployment of the same code. That code is kept in `integration/fixtures`; the tests run that exact file, and the deploy script checks the deployed code matches it.

None of the contracts has an administrator, and only the account can be upgraded: it can replace its own code, with its owner's signature.

## Status

- **Mainnet**: deployed, see `deployments/mainnet.json`, whose `commit` names the revision.
- **Testnet**: deployed, see `deployments/testnet.json`, likewise.
- **Audit**: not yet audited by an outside firm. Beta: keep amounts small.

## Build and test

Needs Rust (the version in `rust-toolchain.toml`, with the `wasm32v1-none` target) and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli).

```
make build     # every contract to target/wasm32v1-none/release
make test      # unit tests, then the integration tests against the Wasm files
make check     # formatting and lints
make vectors   # rewrite spec/vectors/account-reads.json from the built account
make local     # start a local network in Docker with the contracts on it
```

`cargo test` alone runs the unit tests. The integration tests read the Wasm files, so `make test` builds first.

`make local` runs `scripts/local-network.sh up`: a Stellar quickstart container on protocol 30 with testnet's limits, every contract, with a copy of the P-256 passkey verifier, deployed to it, and their addresses written to `app/local-network.json` for the app. `scripts/local-network.sh down` stops it. Nothing leaves the machine.

To see what each wallet transaction costs, and what the lifetimes of ledger entries cost:

```
cargo test -p manatee-integration-tests costs -- --nocapture
cargo test -p manatee-integration-tests lifetimes -- --nocapture
```

## Deploying, and keeping the contracts alive

The contracts have no administrator. The account that deploys them only pays: it gets no power over them.

`scripts/deploy.sh <network> --source <identity>` deploys to testnet or mainnet, from a clean checkout (it refuses uncommitted changes under `contracts/`): it shows what it will publish and where, asks for the network's name as confirmation, deploys, reads the code back to check it, writes `deployments/<network>.json`, and extends the lifetime of everything the wallet depends on as far as the network allows. It stops with an error if any step fails.

Addresses are fixed: each contract's address follows from the paying identity and a salt made from the contract's name and a generation number (`--generation`, default 1). The same identity and generation always give the same addresses, and a contract already at its address with the expected code is left alone. So:

```
stellar keys add manatee-testnet --secure-store      # once: type the 24 words; kept in the macOS Keychain
stellar keys address manatee-testnet                 # the account that will pay
scripts/deploy.sh testnet --source manatee-testnet   # deploy; after a testnet reset, the same again
```

The words do not end up in your shell history. If the phrase's account is not the first one, add `--hd-path <n>`. On testnet a deploy takes a few minutes and costs only test XLM. On mainnet it costs about 150 XLM at the rent of December 2026.

After a reset the faucet funds the account and everything comes back at the same addresses, so the wallet's configuration does not change. New contract code is deployed with a higher `--generation`, which gives new addresses. On testnet the P-256 passkey verifier is a copy of OpenZeppelin's code at a fixed address of our own; on mainnet it is OpenZeppelin's instance. Keep the testnet and mainnet identities apart, and keep the mainnet one offline (a Ledger works: `stellar keys add <name> --ledger`).

If the addresses changed, point the wallet at them: the table in `packages/chain/src/networks.ts`, which both the app and the recovery tool read, and section 12 of `spec/formats.md`. The table takes the P-256 passkey verifier from `P256_VERIFIER` in `packages/core/src/constants.ts`. A test in `packages/chain` compares both networks with `deployments/`.

That is not the end of it. Entries on the network live 180 days at most, and nothing extends these by itself:

| Entry | Who needs it | XLM a year | XLM to restore |
|---|---|---|---|
| Account code | every wallet, for everything | 132 | 43.4 |
| P-256 passkey verifier | every P-256 passkey signature | 51 | 16.8 |
| ML-DSA passkey verifier | every ML-DSA passkey signature | 50 | 16.4 |
| ML-DSA verifier | recovery codes, post-quantum protection | 10 | 3.3 |
| Recovery index | creating a wallet, finding one from a recovery code | 10.5 | 3.5 |
| Deployer | creating a wallet | 8 | 2.6 |
| Key registry | an ML-DSA passkey: creating a wallet with one or adding one, signing in with one on another device | 7.3 | 2.4 |

All of them: about 269 XLM a year. The figures are at mainnet's rent of December 2026, which is the network's minimum and rises with the size of its state. Rent for code goes by the size the code takes in memory: the account's 44 KB are charged as 782 KB.

If one of these is archived, wallets will not pay to restore it, since that would be paying for every wallet, so whatever needs it stops working until somebody restores the entry. No money is lost, and nobody needs permission to restore or extend: any account can pay.

So somebody has to run this for as long as wallets exist, checking every day and extending every month or two:

```
scripts/renew.sh mainnet                      # the days each entry has left
scripts/renew.sh mainnet --check --days 60    # the same, failing below 60 days: run it daily
scripts/renew.sh mainnet --source <identity>  # extend everything, restoring what is archived
```

The account itself extends only its own instance entry, never the code it shares with every other account: otherwise whichever wallet signs first would pay everyone's rent, by amounts fixed in code that cannot be changed later.

On mainnet, OpenZeppelin's P-256 passkey verifier had 55 days left on 2026-12-07 and nobody was extending it.

## How the tests are arranged

- **Unit tests**, next to each contract, run natively. The account's are in `account/src/test`: every operation, every refusal of the lockout rule through real authorization entries, the authorization check called directly for exact error codes, and random batches against random accounts.
- **Integration tests** load the built Wasm into one ledger. Accounts are created through the deployer and every call carries real signatures: a software passkey for P-256, the `ml-dsa` crate for ML-DSA. The test environment enforces mainnet's limits on every call.
- **Shared vectors** in `spec/vectors` tie the contracts to the wallet's TypeScript library in both directions: what the library signs the contracts accept, and what the account returns the library decodes.

The two SDK versions are deliberate. The account builds with `soroban-sdk` 28, which `stellar-accounts` 0.8.0 requires. The other contracts and the integration tests use `soroban-sdk` 30, which has the ML-DSA host functions.
