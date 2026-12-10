# Shared by deploy.sh and renew.sh: talking to a network, and the lifetimes of
# the entries the wallet depends on. Source it; it runs nothing by itself.
# shellcheck shell=bash

LEDGERS_PER_DAY=17280

# The P-256 passkey verifier's code, and OpenZeppelin's instance of it on mainnet.
# Elsewhere deploy.sh puts a copy of our own.
P256_HASH="e63a030d0f1a1481e36059a4837c433083b33e704c1f9625b7314795b6d72b76"
P256_MAINNET="CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR"

# Extra `stellar` options for every command (for example `--config-dir`) go in
# STELLAR_EXTRA_ARGS.
# shellcheck disable=SC2086
cli() {
  stellar "$@" ${STELLAR_EXTRA_ARGS:-}
}

on_network() {
  cli "$@" --rpc-url "$RPC" --network-passphrase "$PASSPHRASE"
}

# The most each transaction may pay for inclusion: 0.1 XLM, so that a busy
# network does not refuse it as too cheap (TxInsufficientFee). The CLI's own
# default is 100 stroops. STELLAR_INCLUSION_FEE, in stroops, overrides it.
export STELLAR_INCLUSION_FEE="${STELLAR_INCLUSION_FEE:-1000000}"

# Sets RPC and PASSPHRASE for a network known by name. A custom network
# brings its own. Returns 1 for a name it does not know.
known_network() {
  case "$1" in
    testnet)
      RPC="${RPC:-https://soroban-testnet.stellar.org}"
      PASSPHRASE="Test SDF Network ; September 2015"
      ;;
    mainnet)
      RPC="${RPC:-https://rpc.lightsail.network}"
      PASSPHRASE="Public Global Stellar Network ; September 2015"
      ;;
    custom)
      [ -n "${RPC:-}" ] && [ -n "${PASSPHRASE:-}" ]
      ;;
    *) return 1 ;;
  esac
}

# The number after "name": in the JSON on standard input, with or without
# quotes around it. The input may span lines.
json_number() {
  tr -d '\n' | sed -n "s/.*\"$1\" *: *\"\{0,1\}\([0-9][0-9]*\).*/\1/p" | head -1
}

# The text after "name": in the JSON on standard input. The input may span
# lines.
json_text() {
  tr -d '\n' | sed -n "s/.*\"$1\" *: *\"\([^\"]*\)\".*/\1/p" | head -1
}

# The members of the object after "name": in the JSON on standard input,
# for an object that holds no other object.
json_object() {
  tr -d '\n' | sed -n "s/.*\"$1\" *: *{\([^{}]*\)}.*/\1/p" | head -1
}

# entry_json code <hash> | instance <contract>
entry_json() {
  case "$1" in
    code) on_network ledger entry fetch contract-code --wasm-hash "$2" --output json ;;
    instance) on_network ledger entry fetch contract-data --contract "$2" --instance --output json ;;
    *) return 2 ;;
  esac
}

# ledgers_left code <hash> | instance <contract>
# Prints how many ledgers the entry has left, negative once it is archived.
# Fails if the entry cannot be read or does not exist.
ledgers_left() {
  local json live latest
  json="$(entry_json "$1" "$2" 2>&1)" || {
    echo "Could not read the $1 entry of $2: $json" >&2
    return 1
  }
  live="$(printf '%s' "$json" | json_number liveUntilLedgerSeq)"
  latest="$(printf '%s' "$json" | json_number latestLedger)"
  if [ -z "$live" ] || [ -z "$latest" ]; then
    echo "The network has no $1 entry for $2." >&2
    return 1
  fi
  echo $((live - latest))
}

# 2073600 -> 120.0
in_days() {
  if [ "$1" -lt 0 ]; then
    echo "archived"
  else
    echo "$(($1 / LEDGERS_PER_DAY)).$((($1 % LEDGERS_PER_DAY) * 10 / LEDGERS_PER_DAY))"
  fi
}

# The longest lifetime the network gives an entry, in ledgers from now.
longest_lifetime() {
  local max
  max="$(on_network network settings --output json | json_number max_entry_ttl)"
  [ -n "$max" ] || {
    echo "Could not read the network's settings." >&2
    return 1
  }
  echo $((max - 1))
}

# The balance of an account, in stroops. Fails if it cannot be read, for
# example when the account does not exist.
balance_of() {
  local balance
  balance="$(on_network ledger entry fetch account --account "$1" --output json | json_number balance)"
  [ -n "$balance" ] || return 1
  echo "$balance"
}

# 1672030079 -> 167.2030079
in_xlm() {
  printf '%d.%07d' $(($1 / 10000000)) $(($1 % 10000000))
}

# keep_alive code <hash> | instance <contract>, then <ledgers> <source>
# Brings an entry back if it is archived, then extends it to <ledgers> from
# now. Prints what it did. Fails loudly: a lifetime that was not extended is
# an outage some months later.
keep_alive() {
  local kind="$1" id="$2" target="$3" source="$4" left flag out
  case "$kind" in
    code) flag="--wasm-hash" ;;
    instance) flag="--contract-id" ;;
    *) return 2 ;;
  esac
  left="$(ledgers_left "$kind" "$id")" || return 1

  if [ "$left" -lt 0 ]; then
    out="$(on_network contract restore "$flag" "$id" --source-account "$source" 2>&1)" || {
      echo "Could not restore the $kind entry of $id:" >&2
      echo "$out" >&2
      return 1
    }
    left="$(ledgers_left "$kind" "$id")" || return 1
    echo "    restored"
  fi

  # Less than a day to gain: leave it.
  if [ $((target - left)) -lt "$LEDGERS_PER_DAY" ]; then
    echo "    $(in_days "$left") days left, nothing to do"
    return 0
  fi

  out="$(on_network contract extend "$flag" "$id" --ledgers-to-extend "$target" \
    --source-account "$source" 2>&1)" || {
    echo "Could not extend the $kind entry of $id:" >&2
    echo "$out" >&2
    return 1
  }
  local after
  after="$(ledgers_left "$kind" "$id")" || return 1
  if [ $((target - after)) -ge "$LEDGERS_PER_DAY" ]; then
    echo "The $kind entry of $id still has only $(in_days "$after") days left after extending:" >&2
    echo "$out" >&2
    return 1
  fi
  echo "    $(in_days "$left") -> $(in_days "$after") days left"
}

# Runs a command that prints a value on its last line of output, and prints
# that line. Shows what the command said if it fails or prints nothing.
last_line_of() {
  local errors out
  errors="$(mktemp)"
  if ! out="$("$@" 2>"$errors")" || [ -z "$out" ]; then
    cat "$errors" >&2
    rm -f "$errors"
    echo "Failed: $*" >&2
    return 1
  fi
  rm -f "$errors"
  printf '%s\n' "$out" | tail -1
}
