# Build and test the Manatee Wallet contracts.
#
#   make build   build every contract to Wasm
#   make test    unit tests, then the integration tests against the Wasm files
#   make vectors rewrite spec/vectors/account-reads.json from the built account
#   make check   formatting and lints
#   make local   start a local network with the contracts on it (needs Docker)

WASM_DIR := target/wasm32v1-none/release

.PHONY: build test unit integration vectors check fmt local

build:
	stellar contract build
	stellar contract build --package manatee-fixture-threshold-policy

unit:
	cargo test

integration: build
	cargo test -p manatee-integration-tests -- --nocapture --test-threads=1

test: unit integration

vectors: build
	MANATEE_WRITE_VECTORS=1 cargo test -p manatee-integration-tests account_reads_file_is_current

fmt:
	cargo fmt --all

check:
	cargo fmt --all -- --check
	cargo clippy --workspace --all-targets -- -D warnings

local: build
	./scripts/local-network.sh up
