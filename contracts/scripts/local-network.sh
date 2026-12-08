#!/usr/bin/env bash
# A local Stellar network with the wallet's contracts on it, for developing
# and testing the app without touching a public network.
#
#   scripts/local-network.sh up      start the network, deploy, write the app's config
#   scripts/local-network.sh deploy  deploy again to a network that is already running
#   scripts/local-network.sh down    stop the network (its state is thrown away)
#   scripts/local-network.sh fund G… give an account 10,000 XLM from the faucet
#
# Needs Docker and the Stellar CLI. The network runs protocol 30 with
# testnet's limits. Nothing leaves this machine.
#
# A local ledger closes every second, so a "day" of 17,280 ledgers passes in
# under five hours. `deploy` extends the contracts as far as the network
# allows, which lasts about five weeks of uptime. After that, run
# `deploy` again.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CONTRACTS="$ROOT/contracts"
WASM="$CONTRACTS/target/wasm32v1-none/release"
CONFIG="$CONTRACTS/.local-network"
OUT="$ROOT/app/local-network.json"

NAME="manatee-local"
PORT="${MANATEE_LOCAL_PORT:-8121}"
RPC="http://localhost:$PORT/rpc"
FRIENDBOT="http://localhost:$PORT/friendbot"
PASSPHRASE="Standalone Network ; February 2017"
ADMIN="manatee-local-admin"
# Issues the test asset (TEST), which the wallet lists on this network.
ISSUER="manatee-local-issuer"
TEST_CODE="TEST"

STELLAR_EXTRA_ARGS="--config-dir $CONFIG"
# shellcheck source=common.sh
. "$CONTRACTS/scripts/common.sh"

healthy() {
  curl -s -m 5 "$RPC" -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' 2>/dev/null | grep -q '"healthy"'
}

start() {
  if healthy; then
    echo "The network is already running at $RPC"
    return
  fi
  stellar container start local --name "$NAME" -p "$PORT:8000" --limits testnet --protocol-version 30
  printf "Waiting for the network"
  for _ in $(seq 1 60); do
    if healthy; then
      echo " ready"
      return
    fi
    printf "."
    sleep 3
  done
  echo
  echo "The network did not become healthy. See: stellar container logs $NAME" >&2
  exit 1
}

fund() {
  curl -s -m 30 "$FRIENDBOT?addr=$1" >/dev/null
  echo "Funded $1"
}

deploy() {
  if ! healthy; then
    echo "No network at $RPC. Run: $0 up" >&2
    exit 1
  fi
  for file in manatee_account manatee_deployer manatee_recovery_index manatee_mldsa_verifier \
    manatee_webauthn_mldsa_verifier manatee_key_registry manatee_fixture_threshold_policy; do
    if [ ! -f "$WASM/$file.wasm" ]; then
      echo "Missing $WASM/$file.wasm. Run: make build" >&2
      exit 1
    fi
  done

  mkdir -p "$CONFIG"
  # A throwaway key that pays for the deployments on this network only.
  cli keys generate "$ADMIN" --overwrite >/dev/null 2>&1
  fund "$(cli keys address "$ADMIN")"

  upload() {
    on_network contract upload --wasm "$1" --source-account "$ADMIN" 2>/dev/null | tail -1
  }
  create() {
    on_network contract deploy --wasm "$1" --source-account "$ADMIN" 2>/dev/null | tail -1
  }

  echo "Deploying to $RPC"
  local account_code deployer index mldsa p256 native policy passkey_mldsa registry
  account_code="$(upload "$WASM/manatee_account.wasm")"
  deployer="$(create "$WASM/manatee_deployer.wasm")"
  index="$(create "$WASM/manatee_recovery_index.wasm")"
  mldsa="$(create "$WASM/manatee_mldsa_verifier.wasm")"
  passkey_mldsa="$(create "$WASM/manatee_webauthn_mldsa_verifier.wasm")"
  registry="$(create "$WASM/manatee_key_registry.wasm")"
  # The verifier OpenZeppelin deployed on the public networks, same bytes.
  p256="$(create "$CONTRACTS/integration/fixtures/oz_webauthn_verifier.wasm")"
  # A test fixture, for trying rules with a threshold. Not part of the wallet.
  policy="$(create "$WASM/manatee_fixture_threshold_policy.wasm")"
  # XLM as a contract. A fresh network does not have it yet.
  on_network contract asset deploy --asset native --source-account "$ADMIN" >/dev/null 2>&1 || true
  native="$(on_network contract id asset --asset native 2>/dev/null | tail -1)"
  # A classic test asset and its token contract, for the wallet's asset list.
  cli keys generate "$ISSUER" --overwrite >/dev/null 2>&1
  local issuer issuer_secret test_asset
  issuer="$(cli keys address "$ISSUER")"
  issuer_secret="$(cli keys secret "$ISSUER")"
  fund "$issuer"
  on_network contract asset deploy --asset "$TEST_CODE:$issuer" --source-account "$ISSUER" >/dev/null 2>&1 || true
  test_asset="$(on_network contract id asset --asset "$TEST_CODE:$issuer" 2>/dev/null | tail -1)"

  for value in "$account_code" "$deployer" "$index" "$mldsa" "$p256" "$native" "$policy" \
    "$passkey_mldsa" "$registry" "$issuer" "$test_asset"; do
    if [ -z "$value" ]; then
      echo "A deployment failed. Run the stellar commands in this script by hand to see why." >&2
      exit 1
    fi
  done

  # New entries live seven days of ledgers here, a day and a half of uptime.
  echo "Extending lifetimes"
  local target contract file
  target="$(longest_lifetime)"
  keep_alive code "$account_code" "$target" "$ADMIN" >/dev/null
  for contract in "$deployer" "$index" "$mldsa" "$p256" "$policy" "$native" "$passkey_mldsa" \
    "$registry" "$test_asset"; do
    keep_alive instance "$contract" "$target" "$ADMIN" >/dev/null
  done
  for file in "$WASM/manatee_deployer.wasm" "$WASM/manatee_recovery_index.wasm" \
    "$WASM/manatee_mldsa_verifier.wasm" "$WASM/manatee_fixture_threshold_policy.wasm" \
    "$WASM/manatee_webauthn_mldsa_verifier.wasm" "$WASM/manatee_key_registry.wasm" \
    "$CONTRACTS/integration/fixtures/oz_webauthn_verifier.wasm"; do
    keep_alive code "$(shasum -a 256 "$file" | cut -d' ' -f1)" "$target" "$ADMIN" >/dev/null
  done

  cat > "$OUT" <<JSON
{
  "rpcUrl": "$RPC",
  "networkPassphrase": "$PASSPHRASE",
  "friendbotUrl": "$FRIENDBOT",
  "nativeToken": "$native",
  "assets": [
    { "code": "$TEST_CODE", "issuer": "$issuer", "domain": "localhost", "order": 1, "contract": "$test_asset", "icon": null }
  ],
  "contracts": {
    "deployer": "$deployer",
    "recoveryIndex": "$index",
    "mlDsaVerifier": "$mldsa",
    "p256Verifier": "$p256",
    "mlDsaPasskeyVerifier": "$passkey_mldsa",
    "keyRegistry": "$registry",
    "accountWasmHash": "$account_code"
  },
  "fixtures": {
    "thresholdPolicy": "$policy",
    "testAssetIssuerSecret": "$issuer_secret"
  }
}
JSON
  echo "Wrote ${OUT#"$ROOT"/}:"
  cat "$OUT"
}

case "${1:-}" in
  up)
    start
    deploy
    ;;
  deploy)
    deploy
    ;;
  down)
    stellar container stop "$NAME"
    ;;
  fund)
    fund "${2:?usage: $0 fund G…}"
    ;;
  *)
    sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
