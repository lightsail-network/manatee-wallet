#!/usr/bin/env bash
# Deploys the wallet's contracts to a network and records where they are.
#
#   scripts/deploy.sh testnet --source <identity> [--generation <n>]
#   scripts/deploy.sh mainnet --source <identity> [--generation <n>]
#   scripts/deploy.sh custom  --source <identity> --rpc-url <url> --network-passphrase <text> [--name <name>]
#
# <identity> is a Stellar CLI identity that pays for the deployment
# (`stellar keys ls`). It gets no power over anything it deploys: none of the
# contracts has an administrator. To make one from a 24-word phrase, kept in
# the macOS Keychain:  stellar keys add <identity> --secure-store
#
# Fixed addresses. A contract's address follows from the network, the paying
# account and a salt. The salt of each contract here is
# sha256("manatee-wallet/<contract>/<generation>"), so the same identity and
# generation always give the same addresses: after a testnet reset, run this
# again with the same identity and nothing in the wallet's configuration
# changes. A contract already at its address with the expected code is left
# as it is, so running this twice is harmless. To deploy new code, raise
# --generation (default 1): new code gets new addresses.
#
# What it does, after showing the plan and asking for confirmation:
#   1. builds the contracts and prints their hashes and addresses;
#   2. on testnet, has the faucet fund the paying account if it does not exist;
#   3. uploads the account's code; deploys the deployer, the recovery index,
#      the ML-DSA verifier, the ML-DSA passkey verifier and the key registry,
#      skipping what is already there;
#   4. reads the deployed contracts back and checks their code is what was built;
#   5. writes deployments/<network>.json;
#   6. extends the lifetime of everything the wallet depends on as far as the
#      network allows, the P-256 passkey verifier included, and checks that it did.
#
# On mainnet the P-256 passkey verifier is the one OpenZeppelin deployed, and its code
# is checked against integration/fixtures. Testnet, which is reset now and
# then, and custom networks get their own copy of those bytes, at a fixed
# address like the rest.
#
# The lifetimes run out again: see scripts/renew.sh, which has to be run
# every few months for as long as the wallet is in use. If step 5 fails, the
# deployment stands and is recorded; run scripts/renew.sh to finish it.
#
# Deploying publishes the contracts' code. `--yes` skips the confirmation.
# Extra `stellar` options for every command (for example `--config-dir`) go in
# STELLAR_EXTRA_ARGS.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=common.sh
. "$ROOT/scripts/common.sh"
WASM="$ROOT/target/wasm32v1-none/release"
FIXTURE="$ROOT/integration/fixtures/oz_webauthn_verifier.wasm"

usage() {
  sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

NETWORK="${1:-}"
[ -n "$NETWORK" ] || usage
shift

SOURCE=""
RPC="${RPC:-}"
PASSPHRASE=""
NAME=""
GENERATION=1
YES=0
while [ $# -gt 0 ]; do
  case "$1" in
    --source | --rpc-url | --network-passphrase | --name | --generation)
      [ $# -ge 2 ] || usage
      case "$1" in
        --source) SOURCE="$2" ;;
        --rpc-url) RPC="$2" ;;
        --network-passphrase) PASSPHRASE="$2" ;;
        --name) NAME="$2" ;;
        --generation) GENERATION="$2" ;;
      esac
      shift 2
      ;;
    --yes) YES=1; shift ;;
    *) usage ;;
  esac
done
[ -n "$SOURCE" ] || usage
known_network "$NETWORK" || usage

case "$GENERATION" in
  '' | *[!0-9]*) echo "--generation takes a number." >&2; exit 1 ;;
esac

# On mainnet, OpenZeppelin's instance. Elsewhere, a copy of our own.
P256=""
if [ "$NETWORK" = mainnet ]; then
  P256="$P256_MAINNET"
fi
NAME="${NAME:-$NETWORK}"
OUT="$ROOT/deployments/$NAME.json"

hash_of() {
  shasum -a 256 "$1" | cut -d' ' -f1
}

# The hash of the code a deployed contract runs.
deployed_hash() {
  local file error
  file="$(mktemp)"
  if ! error="$(on_network contract fetch --id "$1" --out-file "$file" 2>&1 >/dev/null)"; then
    rm -f "$file"
    echo "Could not read the code of $1: $error" >&2
    return 1
  fi
  hash_of "$file"
  rm -f "$file"
}

echo "Building"
if ! BUILD_OUTPUT="$(cd "$ROOT" && stellar contract build 2>&1)"; then
  echo "$BUILD_OUTPUT" >&2
  exit 1
fi

ACCOUNT_HASH="$(hash_of "$WASM/manatee_account.wasm")"
DEPLOYER_HASH="$(hash_of "$WASM/manatee_deployer.wasm")"
INDEX_HASH="$(hash_of "$WASM/manatee_recovery_index.wasm")"
MLDSA_HASH="$(hash_of "$WASM/manatee_mldsa_verifier.wasm")"
PASSKEY_MLDSA_HASH="$(hash_of "$WASM/manatee_webauthn_mldsa_verifier.wasm")"
REGISTRY_HASH="$(hash_of "$WASM/manatee_key_registry.wasm")"
[ "$(hash_of "$FIXTURE")" = "$P256_HASH" ] || {
  echo "integration/fixtures/oz_webauthn_verifier.wasm is not the file this script expects." >&2
  exit 1
}

COMMIT="$(git -C "$ROOT" rev-parse HEAD)"
DIRTY=""
if [ -n "$(git -C "$ROOT" status --porcelain -- . ':!deployments')" ]; then
  DIRTY=" (with uncommitted changes under contracts/)"
fi
PAYER="$(cli keys address "$SOURCE")"

# The salt of a contract for this generation, as 64 hex digits.
salt_of() {
  printf 'manatee-wallet/%s/%s' "$1" "$GENERATION" | shasum -a 256 | cut -d' ' -f1
}

# The address a contract gets from this identity and its salt.
address_of() {
  last_line_of on_network contract id wasm --salt "$(salt_of "$1")" --source-account "$SOURCE"
}

# Whether the network has an instance at this address (live or archived).
has_instance() {
  entry_json instance "$1" 2>/dev/null | grep -q '"liveUntilLedgerSeq"'
}

# Whether the network has the code with this hash (live or archived).
has_code() {
  entry_json code "$1" 2>/dev/null | grep -q '"liveUntilLedgerSeq"'
}

state_of() {
  if has_instance "$1"; then echo "already there"; else echo "to deploy"; fi
}

DEPLOYER="$(address_of deployer)"
INDEX="$(address_of recovery-index)"
MLDSA="$(address_of mldsa-verifier)"
PASSKEY_MLDSA="$(address_of mldsa-passkey-verifier)"
REGISTRY="$(address_of key-registry)"
P256_STATE="OpenZeppelin's, checked"
if [ -z "$P256" ]; then
  P256="$(address_of p256-verifier)"
  P256_STATE="our copy, $(state_of "$P256")"
fi
if has_code "$ACCOUNT_HASH"; then ACCOUNT_STATE="already there"; else ACCOUNT_STATE="to upload"; fi

cat <<SUMMARY

Network      $NAME
RPC          $RPC
Passphrase   $PASSPHRASE
Paid by      $SOURCE ($PAYER)
Commit       $COMMIT$DIRTY
Generation   $GENERATION

Account code             $ACCOUNT_HASH  $ACCOUNT_STATE
Deployer                 $DEPLOYER  $(state_of "$DEPLOYER")
Recovery index           $INDEX  $(state_of "$INDEX")
ML-DSA verifier          $MLDSA  $(state_of "$MLDSA")
ML-DSA passkey verifier  $PASSKEY_MLDSA  $(state_of "$PASSKEY_MLDSA")
Key registry             $REGISTRY  $(state_of "$REGISTRY")
P-256 passkey verifier   $P256  $P256_STATE
Then every one of them extended as far as the network allows.

This publishes the contracts' code on $NAME. It cannot be undone.
SUMMARY

if [ "$NETWORK" != "custom" ] && [ -n "$DIRTY" ]; then
  echo "Refusing to deploy to $NETWORK from a tree with uncommitted changes." >&2
  exit 1
fi

if [ "$YES" -ne 1 ]; then
  printf "Type the network's name (%s) to go on: " "$NAME"
  read -r answer
  [ "$answer" = "$NAME" ] || { echo "Stopped."; exit 1; }
fi

if [ "$NETWORK" = mainnet ]; then
  echo "Checking the P-256 passkey verifier at $P256"
  FOUND="$(deployed_hash "$P256")"
  [ "$FOUND" = "$P256_HASH" ] || {
    echo "The P-256 passkey verifier on $NAME runs $FOUND, expected $P256_HASH." >&2
    exit 1
  }
fi

# A fresh or reset testnet: the faucet funds the paying account.
if [ "$NETWORK" = testnet ] && [ -z "$(balance_of "$PAYER" 2>/dev/null)" ]; then
  echo "Funding $PAYER from the testnet faucet"
  curl -s -m 60 "https://friendbot.stellar.org/?addr=$PAYER" >/dev/null
  [ -n "$(balance_of "$PAYER" 2>/dev/null)" ] || {
    echo "The faucet did not fund $PAYER. Try again in a minute." >&2
    exit 1
  }
fi

echo "Deploying"
if has_code "$ACCOUNT_HASH"; then
  echo "  account code already there"
else
  UPLOADED="$(last_line_of on_network contract upload --wasm "$WASM/manatee_account.wasm" --source-account "$SOURCE")"
  [ "$UPLOADED" = "$ACCOUNT_HASH" ] || { echo "The uploaded account code has another hash." >&2; exit 1; }
  echo "  account code uploaded"
fi

# deploy_at <label> <name> <address> <wasm file> <code hash>
# Leaves a contract that is already at its address with the expected code;
# refuses one with other code; deploys one that is missing.
deploy_at() {
  local label="$1" name="$2" address="$3" file="$4" hash="$5" found made
  if has_instance "$address"; then
    found="$(deployed_hash "$address")"
    if [ "$found" != "$hash" ]; then
      echo "$label: $address already runs $found, not $hash. Deploy new code with a higher --generation." >&2
      exit 1
    fi
    echo "  $label already there"
    return
  fi
  made="$(last_line_of on_network contract deploy --wasm "$file" --salt "$(salt_of "$name")" --source-account "$SOURCE")"
  [ "$made" = "$address" ] || { echo "$label went to $made, expected $address." >&2; exit 1; }
  echo "  $label deployed"
}
deploy_at "deployer" deployer "$DEPLOYER" "$WASM/manatee_deployer.wasm" "$DEPLOYER_HASH"
deploy_at "recovery index" recovery-index "$INDEX" "$WASM/manatee_recovery_index.wasm" "$INDEX_HASH"
deploy_at "ML-DSA verifier" mldsa-verifier "$MLDSA" "$WASM/manatee_mldsa_verifier.wasm" "$MLDSA_HASH"
deploy_at "ML-DSA passkey verifier" mldsa-passkey-verifier "$PASSKEY_MLDSA" \
  "$WASM/manatee_webauthn_mldsa_verifier.wasm" "$PASSKEY_MLDSA_HASH"
deploy_at "key registry" key-registry "$REGISTRY" "$WASM/manatee_key_registry.wasm" "$REGISTRY_HASH"
if [ "$NETWORK" != mainnet ]; then
  deploy_at "P-256 passkey verifier" p256-verifier "$P256" "$FIXTURE" "$P256_HASH"
fi

echo "Reading back"
check() {
  local found
  found="$(deployed_hash "$2")"
  [ "$found" = "$3" ] || { echo "$1 at $2 runs $found, expected $3" >&2; exit 1; }
  echo "  $1 $2"
}
check "deployer        " "$DEPLOYER" "$DEPLOYER_HASH"
check "recovery index  " "$INDEX" "$INDEX_HASH"
check "ML-DSA verifier " "$MLDSA" "$MLDSA_HASH"
check "ML-DSA passkey verifier" "$PASSKEY_MLDSA" "$PASSKEY_MLDSA_HASH"
check "key registry    " "$REGISTRY" "$REGISTRY_HASH"
check "P-256 passkey verifier " "$P256" "$P256_HASH"

mkdir -p "$ROOT/deployments"
cat > "$OUT" <<JSON
{
  "network": "$NAME",
  "networkPassphrase": "$PASSPHRASE",
  "deployedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "commit": "$COMMIT",
  "stellarCli": "$(stellar --version | head -1)",
  "deployedBy": "$PAYER",
  "generation": $GENERATION,
  "contracts": {
    "deployer": { "address": "$DEPLOYER", "wasmHash": "$DEPLOYER_HASH" },
    "recoveryIndex": { "address": "$INDEX", "wasmHash": "$INDEX_HASH" },
    "mlDsaVerifier": { "address": "$MLDSA", "wasmHash": "$MLDSA_HASH" },
    "mlDsaPasskeyVerifier": { "address": "$PASSKEY_MLDSA", "wasmHash": "$PASSKEY_MLDSA_HASH" },
    "keyRegistry": { "address": "$REGISTRY", "wasmHash": "$REGISTRY_HASH" },
    "p256Verifier": { "address": "$P256", "wasmHash": "$P256_HASH" }
  },
  "accountWasmHash": "$ACCOUNT_HASH"
}
JSON
echo "Wrote ${OUT#"$ROOT"/}"

echo "Extending lifetimes"
TARGET="$(longest_lifetime)"
FAILED=0
extend() {
  echo "  $3"
  keep_alive "$1" "$2" "$TARGET" "$SOURCE" || FAILED=1
}
extend code "$ACCOUNT_HASH" "account code"
extend instance "$DEPLOYER" "deployer"
extend code "$DEPLOYER_HASH" "deployer code"
extend instance "$INDEX" "recovery index"
extend code "$INDEX_HASH" "recovery index code"
extend instance "$MLDSA" "ML-DSA verifier"
extend code "$MLDSA_HASH" "ML-DSA verifier code"
extend instance "$PASSKEY_MLDSA" "ML-DSA passkey verifier"
extend code "$PASSKEY_MLDSA_HASH" "ML-DSA passkey verifier code"
extend instance "$REGISTRY" "key registry"
extend code "$REGISTRY_HASH" "key registry code"
extend instance "$P256" "P-256 passkey verifier"
extend code "$P256_HASH" "P-256 passkey verifier code"
if [ "$FAILED" -ne 0 ]; then
  echo "The contracts are deployed and recorded, but not every lifetime was extended." >&2
  if [ "$NETWORK" = custom ]; then
    echo "Run: scripts/renew.sh custom --name $NAME --rpc-url $RPC --network-passphrase '$PASSPHRASE' --source $SOURCE" >&2
  else
    echo "Run: scripts/renew.sh $NETWORK --source $SOURCE" >&2
  fi
  exit 1
fi
echo "Done. The lifetimes run out again: see scripts/renew.sh."
