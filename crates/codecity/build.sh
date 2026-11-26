#!/usr/bin/env bash
# Builds the codecity crate to WebAssembly and installs the JS glue and the
# .wasm binary where the site expects them.
#   site/src/wasm/codecity.js, codecity.d.ts, codecity_bg.wasm  (moved out)
#   site/public/wasm/codecity_bg.wasm
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
TARGET_DIR="${CARGO_TARGET_DIR:-$HERE/target}"

SRC_DIR="$REPO/site/src/wasm"
PUB_DIR="$REPO/site/public/wasm"

cd "$HERE"
cargo build --release --target wasm32-unknown-unknown

mkdir -p "$SRC_DIR" "$PUB_DIR"
wasm-bindgen --target web --out-name codecity --out-dir "$SRC_DIR" \
  "$TARGET_DIR/wasm32-unknown-unknown/release/codecity.wasm"

mv -f "$SRC_DIR/codecity_bg.wasm" "$PUB_DIR/codecity_bg.wasm"

echo "wrote $SRC_DIR/codecity.js"
echo "wrote $SRC_DIR/codecity.d.ts"
echo "wrote $PUB_DIR/codecity_bg.wasm ($(wc -c < "$PUB_DIR/codecity_bg.wasm") bytes)"
