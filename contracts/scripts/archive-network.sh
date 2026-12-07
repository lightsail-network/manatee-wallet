#!/usr/bin/env bash
# A second local Stellar network on which new contract data expires within
# seconds unless something extends it, to test archived entries (restoring,
# reading, recovering an idle wallet). Separate from local-network.sh: its own
# container and port.
#
#   scripts/archive-network.sh up      start it, deploy the contracts, write its config
#   scripts/archive-network.sh down    stop it (its state is thrown away)
#
# How: quickstart applies a Soroban settings upgrade (a ConfigUpgradeSet) when
# it starts, from config-settings/p<version>/<limits>.json. This script makes
# a copy of the testnet limits with short state-archival settings, mounts it
# as a limits file named "archive", and starts quickstart with
# --limits archive. New persistent entries then live MIN_PERSISTENT_TTL
# ledgers and eviction scans from the first bucket level. The shared
# contracts are extended after deploying, so that only what a test creates
# expires.
#
# Limit: the network's maximum entry TTL cannot be set below 61 days
# (stellar-core MinimumSorobanNetworkConfig::MAXIMUM_ENTRY_LIFETIME), and an
# entry extended by a contract (a token balance extended 30 days by the
# Stellar asset contract on every write) does not expire within a test.
#
# Writes the network's config (the shape of app/local-network.json) to
# $MANATEE_ARCHIVE_DIR/network.json (default: $TMPDIR/manatee-archive).
# Needs Docker, jq and the Stellar CLI. Nothing leaves this machine.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CONTRACTS="$ROOT/contracts"
WASM="$CONTRACTS/target/wasm32v1-none/release"
DIR="${MANATEE_ARCHIVE_DIR:-${TMPDIR:-/tmp}/manatee-archive}"
CONFIG="$DIR/cli"
OUT="$DIR/network.json"
LIMITS="$DIR/archive.json"

NAME="manatee-archive"
PORT="${MANATEE_ARCHIVE_PORT:-8131}"
IMAGE="${MANATEE_ARCHIVE_IMAGE:-stellar/quickstart:latest}"
PROTOCOL=30
RPC="http://localhost:$PORT/rpc"
FRIENDBOT="http://localhost:$PORT/friendbot"
PASSPHRASE="Standalone Network ; February 2017"
ADMIN="manatee-archive-admin"

# Ledgers. A local ledger closes about every second.
MIN_PERSISTENT_TTL="${MIN_PERSISTENT_TTL:-20}"
MIN_TEMPORARY_TTL="${MIN_TEMPORARY_TTL:-16}"
# How long the shared contracts are kept alive (below the maximum entry TTL).
KEEP_LEDGERS="${KEEP_LEDGERS:-3000000}"

cli() { stellar "$@" --config-dir "$CONFIG"; }
on_network() { cli "$@" --rpc-url "$RPC" --network-passphrase "$PASSPHRASE"; }

healthy() {
  curl -s -m 5 "$RPC" -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' 2>/dev/null | grep -q '"healthy"'
}

limits_file() {
  mkdir -p "$DIR"
  docker run --rm --entrypoint cat "$IMAGE" "/opt/stellar-default/local/core/etc/config-settings/p$PROTOCOL/testnet.json" |
    jq --argjson p "$MIN_PERSISTENT_TTL" --argjson t "$MIN_TEMPORARY_TTL" '
      .updated_entry |= map(
        if has("state_archival") then
          .state_archival.min_persistent_ttl = $p
          | .state_archival.min_temporary_ttl = $t
          | .state_archival.starting_eviction_scan_level = 1
        else . end)' > "$LIMITS"
}

start() {
  if healthy; then
    echo "The archive network is already running at $RPC"
    return
  fi
  limits_file
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker run -d --name "$NAME" -p "$PORT:8000" \
    -v "$LIMITS:/opt/stellar-default/local/core/etc/config-settings/p$PROTOCOL/archive.json:ro" \
    "$IMAGE" --local --enable rpc --protocol-version "$PROTOCOL" --limits archive >/dev/null
  printf "Waiting for the archive network"
  for _ in $(seq 1 100); do
    if healthy && docker logs "$NAME" 2>&1 | grep -q "upgrades: soroban config done" &&
      [ "$(docker logs "$NAME" 2>&1 | grep -c 'upgrades: soroban config done')" -ge 2 ]; then
      echo " ready"
      return
    fi
    if docker logs "$NAME" 2>&1 | grep -q "Unable to upgrade Soroban Config\|fail"; then
      echo
      docker logs "$NAME" 2>&1 | grep -i "upgrade" | tail -20 >&2
      exit 1
    fi
    printf "."
    sleep 3
  done
  echo
  echo "The archive network did not become ready. See: docker logs $NAME" >&2
  exit 1
}

deploy() {
  mkdir -p "$CONFIG"
  cli keys generate "$ADMIN" --overwrite >/dev/null 2>&1
  curl -s -m 30 "$FRIENDBOT?addr=$(cli keys address "$ADMIN")" >/dev/null

  # Keeps a contract instance, or uploaded code, alive for KEEP_LEDGERS
  # ledgers. Done right after each upload or deployment: anything left
  # MIN_PERSISTENT_TTL ledgers is archived.
  keep() { on_network contract extend --id "$1" --ledgers-to-extend "$KEEP_LEDGERS" --source-account "$ADMIN" >/dev/null; }
  keep_code() {
    # Code uploaded by an earlier run may already be archived: restore it first.
    on_network contract restore --wasm-hash "$1" --source-account "$ADMIN" >/dev/null 2>&1 || true
    on_network contract extend --wasm-hash "$1" --ledgers-to-extend "$KEEP_LEDGERS" --source-account "$ADMIN" >/dev/null
  }
  upload() { on_network contract upload --wasm "$1" --source-account "$ADMIN" 2>/dev/null | tail -1; }
  # Uploads the code, keeps it alive, deploys an instance of it.
  create() {
    local hash
    hash="$(upload "$1")"
    keep_code "$hash"
    local id
    id="$(on_network contract deploy --wasm-hash "$hash" --source-account "$ADMIN" 2>/dev/null | tail -1)"
    keep "$id"
    echo "$id"
  }

  echo "Deploying to $RPC"
  local account_code deployer index mldsa p256 native policy
  account_code="$(upload "$WASM/manatee_account.wasm")"
  keep_code "$account_code"
  deployer="$(create "$WASM/manatee_deployer.wasm")"
  index="$(create "$WASM/manatee_recovery_index.wasm")"
  mldsa="$(create "$WASM/manatee_mldsa_verifier.wasm")"
  p256="$(create "$CONTRACTS/integration/fixtures/oz_webauthn_verifier.wasm")"
  policy="$(create "$WASM/manatee_fixture_threshold_policy.wasm")"
  on_network contract asset deploy --asset native --source-account "$ADMIN" >/dev/null 2>&1 || true
  native="$(on_network contract id asset --asset native 2>/dev/null | tail -1)"
  keep "$native"
  for value in "$account_code" "$deployer" "$index" "$mldsa" "$p256" "$native" "$policy"; do
    [ -n "$value" ] || { echo "A deployment failed." >&2; exit 1; }
  done

  cat > "$OUT" <<JSON
{
  "rpcUrl": "$RPC",
  "networkPassphrase": "$PASSPHRASE",
  "friendbotUrl": "$FRIENDBOT",
  "nativeToken": "$native",
  "contracts": {
    "deployer": "$deployer",
    "recoveryIndex": "$index",
    "mlDsaVerifier": "$mldsa",
    "p256Verifier": "$p256",
    "accountWasmHash": "$account_code"
  },
  "fixtures": {
    "thresholdPolicy": "$policy"
  },
  "archival": {
    "minPersistentTtl": $MIN_PERSISTENT_TTL,
    "minTemporaryTtl": $MIN_TEMPORARY_TTL
  }
}
JSON
  echo "Wrote $OUT"
  cat "$OUT"
}

case "${1:-}" in
  up) start; deploy ;;
  deploy) deploy ;;
  down) docker rm -f "$NAME" >/dev/null && echo "Stopped $NAME" ;;
  *) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
