#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:$PATH"

if ! command -v cargo >/dev/null 2>&1; then
  echo "Installing Rust stable toolchain (minimal + wasm32-unknown-unknown)..."
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable --target wasm32-unknown-unknown
  export PATH="$HOME/.cargo/bin:$PATH"
else
  if command -v rustup >/dev/null 2>&1; then
    rustup target add wasm32-unknown-unknown >/dev/null 2>&1 || true
  fi
fi

WASM_BINDGEN_VERSION="0.2.130"
WASM_BINDGEN_LINUX_SHA256="9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f"

if ! command -v wasm-bindgen >/dev/null 2>&1 || [[ "$(wasm-bindgen --version 2>/dev/null || true)" != "wasm-bindgen $WASM_BINDGEN_VERSION" ]]; then
  TOOLS_DIR="${TMPDIR:-/tmp}/controller-studio-tools"
  mkdir -p "$TOOLS_DIR"
  BIN="$TOOLS_DIR/wasm-bindgen"
  if [[ ! -x "$BIN" ]] || [[ "$("$BIN" --version 2>/dev/null || true)" != "wasm-bindgen $WASM_BINDGEN_VERSION" ]]; then
    ASSET="wasm-bindgen-${WASM_BINDGEN_VERSION}-x86_64-unknown-linux-musl"
    ARCHIVE="$TOOLS_DIR/${ASSET}.tar.gz"
    echo "Downloading verified wasm-bindgen ${WASM_BINDGEN_VERSION}..."
    curl --proto '=https' --tlsv1.2 -sSfL \
      "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/${WASM_BINDGEN_VERSION}/${ASSET}.tar.gz" \
      -o "$ARCHIVE"
    echo "${WASM_BINDGEN_LINUX_SHA256}  ${ARCHIVE}" | sha256sum -c -
    tar -xzf "$ARCHIVE" -C "$TOOLS_DIR" "${ASSET}/wasm-bindgen"
    mv "$TOOLS_DIR/${ASSET}/wasm-bindgen" "$BIN"
    chmod +x "$BIN"
    rm -rf "$ARCHIVE" "$TOOLS_DIR/${ASSET}"
  fi
  export WASM_BINDGEN="$BIN"
fi

npm --prefix apps/workbench run build
