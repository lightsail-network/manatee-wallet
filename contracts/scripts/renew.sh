#!/usr/bin/env bash
# Shows how long the contracts the wallet depends on have left on a network,
# and extends them.
#
#   scripts/renew.sh <network>                      show the days each entry has left
#   scripts/renew.sh <network> --check [--days 60]  the same, failing if any has fewer
#   scripts/renew.sh <network> --source <identity>  extend every entry as far as the network allows
#
# <network> is testnet, mainnet, or `custom --name <name> --rpc-url <url>
# --network-passphrase <text>`. The entries are those of
# deployments/<name>.json: the account's code, and the code and instance of
# the deployer, the recovery index, the ML-DSA verifier, the P-256 passkey verifier,
# and, where deployed, the ML-DSA passkey verifier and the key registry. On
# mainnet the P-256 passkey verifier is OpenZeppelin's; nobody is obliged to keep it.
#
# Why this has to run. An entry lives 180 days at most. Nothing extends these
# by itself: the account extends its own entry and never the code it shares
# with every other account. Once one is archived, the next wallet to need it
# would have to pay for restoring it, which costs more than a wallet's fee
# account holds (43 XLM for the account's code at the rent of December 2026),
# so wallets stop working until somebody restores it. No money is lost, and
# nobody needs permission: any account can pay. This script restores what is
# archived before extending it.
#
# Run it with --check every day and without it every month or two. A year of
# all of them costs about 269 XLM at the rent of December 2026, and the
# rent rises with the size of the network's state. `--yes` skips the
# confirmation, for a scheduled job. Exits with an error if anything could
# not be read or extended.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=common.sh
. "$ROOT/scripts/common.sh"

usage() {
  sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

NETWORK="${1:-}"
[ -n "$NETWORK" ] || usage
shift

SOURCE=""
RPC="${RPC:-}"
PASSPHRASE=""
NAME=""
CHECK=0
DAYS=60
YES=0
while [ $# -gt 0 ]; do
  case "$1" in
    --source | --rpc-url | --network-passphrase | --name | --days)
      [ $# -ge 2 ] || usage
      case "$1" in
        --source) SOURCE="$2" ;;
        --rpc-url) RPC="$2" ;;
        --network-passphrase) PASSPHRASE="$2" ;;
        --name) NAME="$2" ;;
        --days) DAYS="$2" ;;
      esac
      shift 2
      ;;
    --check) CHECK=1; shift ;;
    --yes) YES=1; shift ;;
    *) usage ;;
  esac
done
known_network "$NETWORK" || usage
NAME="${NAME:-$NETWORK}"
FILE="$ROOT/deployments/$NAME.json"
[ -f "$FILE" ] || {
  echo "No deployments/$NAME.json: nothing is known to be deployed on $NAME." >&2
  exit 1
}

# A contract's entry in the deployment record: "name": { "address": ..., "wasmHash": ... }
address_of() {
  json_object "$1" < "$FILE" | json_text address
}
hash_of_record() {
  json_object "$1" < "$FILE" | json_text wasmHash
}

# kind, id, what it is. One entry per line.
entries() {
  echo "code $(json_text accountWasmHash < "$FILE") account code"
  local name
  for name in deployer recoveryIndex mlDsaVerifier p256Verifier; do
    echo "instance $(address_of "$name") $name"
    echo "code $(hash_of_record "$name") $name code"
  done
  # Deployed later: only where the record has them.
  for name in mlDsaPasskeyVerifier keyRegistry; do
    if [ -n "$(json_object "$name" < "$FILE")" ]; then
      echo "instance $(address_of "$name") $name"
      echo "code $(hash_of_record "$name") $name code"
    fi
  done
}

LIST="$(entries)"
if printf '%s\n' "$LIST" | grep -q "^[a-z]*  "; then
  echo "deployments/$NAME.json is missing an address or a hash." >&2
  exit 1
fi

show() {
  local kind id what left least=""
  # On its own descriptor: the commands inside would read the list otherwise.
  while read -r kind id what <&3; do
    left="$(ledgers_left "$kind" "$id")"
    if [ "$left" -lt 0 ]; then
      printf '  %-22s %13s   %s\n' "$what" "archived" "$id"
    else
      printf '  %-22s %8s days   %s\n' "$what" "$(in_days "$left")" "$id"
    fi
    if [ -z "$least" ] || [ "$left" -lt "$least" ]; then
      least="$left"
    fi
  done 3<<EOF
$LIST
EOF
  LEAST="$least"
}

echo "Contracts on $NAME ($RPC)"
show

if [ "$CHECK" -eq 1 ]; then
  if [ "$LEAST" -lt $((DAYS * LEDGERS_PER_DAY)) ]; then
    echo "An entry has fewer than $DAYS days left. Extend them: run this again with --source <identity> in place of --check." >&2
    exit 1
  fi
  echo "Every entry has at least $DAYS days left."
  exit 0
fi

[ -n "$SOURCE" ] || exit 0

TARGET="$(longest_lifetime)"
PAYER="$(cli keys address "$SOURCE")"
BEFORE="$(balance_of "$PAYER")" || {
  echo "Could not read the balance of $PAYER on $NAME. Does the account exist?" >&2
  exit 1
}
echo
echo "To extend each to $(in_days "$TARGET") days, paid by $SOURCE ($PAYER, $(in_xlm "$BEFORE") XLM)."
if [ "$YES" -ne 1 ]; then
  printf "Type the network's name (%s) to go on: " "$NAME"
  read -r answer
  [ "$answer" = "$NAME" ] || { echo "Stopped."; exit 1; }
fi

FAILED=0
while read -r kind id what <&3; do
  echo "  $what"
  keep_alive "$kind" "$id" "$TARGET" "$SOURCE" || FAILED=1
done 3<<EOF
$LIST
EOF

# What it cost, if the balance can still be read and nothing came in meanwhile.
# Not reading it is no reason to skip the outcome below.
AFTER="$(balance_of "$PAYER" 2>/dev/null || true)"
echo
if [ -n "$AFTER" ] && [ "$AFTER" -le "$BEFORE" ]; then
  echo "Paid $(in_xlm $((BEFORE - AFTER))) XLM."
fi
if [ "$FAILED" -ne 0 ]; then
  echo "Not every entry was extended. See above." >&2
  exit 1
fi
show
