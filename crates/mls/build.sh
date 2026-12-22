#!/bin/sh
# Rebuilds the WebAssembly module used by the web client.
# Needs Rust with the wasm32-unknown-unknown target and wasm-bindgen-cli 0.2.130.
set -eu
cd "$(dirname "$0")"
RUSTFLAGS="--remap-path-prefix=$HOME=/build --remap-path-prefix=$PWD=/crate" \
  cargo build --release --locked --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir ../../web/src/core/mls/pkg --out-name mls \
  target/wasm32-unknown-unknown/release/splince_mls.wasm
