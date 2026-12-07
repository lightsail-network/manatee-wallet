# Fixtures

`oz_webauthn_verifier.wasm` is the P-256 WebAuthn verifier that OpenZeppelin
deployed. Manatee Wallet uses OpenZeppelin's instance on mainnet and its own
copy of the same code on testnet. It is OpenZeppelin's work, under the MIT
licence in `contracts/LICENSE-OpenZeppelin`. It was downloaded from the
network on 2026-12-06 and is the same code on both networks:

| Network | Contract |
|---|---|
| Mainnet | `CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR` |
| Testnet | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |

SHA-256 of the file, which is the contract's Wasm hash:
`e63a030d0f1a1481e36059a4837c433083b33e704c1f9625b7314795b6d72b76`

To download it again:

```
stellar contract fetch --id CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR \
  --network mainnet --out-file oz_webauthn_verifier.wasm
```

The integration tests run this exact file, so they test the verifier the
wallet's accounts will call, not a rebuild of it.

`acvp_ml_dsa_sigver.json` holds NIST's signature verification vectors for
ML-DSA, from the [ACVP server repository](https://github.com/usnistgov/ACVP-Server)
(`gen-val/json-files/ML-DSA-sigVer-FIPS204/internalProjection.json`),
downloaded on 2026-12-06. Only the three groups for the external interface
with pure messages are kept, one per parameter set, and the secret keys are
left out. `src/acvp.rs` runs them through the host functions the ML-DSA
verifier calls.
