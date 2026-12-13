# Contributing to Controller Studio

Thank you for your interest in contributing to Controller Studio!

Controller Studio is a local-first, GPL-3.0-or-later workstation for VESC®-compatible motor controllers built on a shared Rust core (`crates/controller-core`), native host/CLI (`crates/controller-host`, `crates/controller-cli`), WebAssembly bindings (`crates/controller-wasm`), and a static Next.js + Tauri 2 workbench (`apps/workbench`).

## Before you start

1. Read [AGENTS.md](AGENTS.md) for module boundaries, UI conventions, and hardware compatibility rules.
2. Check [ROADMAP.md](ROADMAP.md) and [docs/platform-status.md](docs/platform-status.md) for current verification coverage.
3. Keep protocol framing, wire codecs, schema handling, and file formats inside `crates/controller-core` so desktop, mobile, web (WASM), and CLI share identical behavior.

## Local development setup

Install:
- [Stable Rust](https://rustup.rs/) with the WebAssembly target: `rustup target add wasm32-unknown-unknown`
- Matching `wasm-bindgen-cli`: `cargo install wasm-bindgen-cli --version 0.2.130 --locked`
- [Node.js 24+](https://nodejs.org/)
- For desktop/mobile native builds, install the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/)

```sh
# Install frontend dependencies and build WASM + static export
npm --prefix apps/workbench ci
npm --prefix apps/workbench run build

# Start Next.js development server
npm --prefix apps/workbench run dev

# Or launch the native Tauri desktop window
cd apps/workbench && npm run tauri -- dev
```

## Verification checks

Run the checks relevant to your change before opening a pull request:

```sh
# Rust formatting, lints, unit/integration tests, and WASM target check
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
cargo check --locked --target wasm32-unknown-unknown -p controller-wasm

# Workbench typecheck, static build, and Playwright browser tests
npm --prefix apps/workbench run typecheck
npm --prefix apps/workbench run build
npm --prefix apps/workbench run test:static
npm --prefix apps/workbench run test:mobile-web
```

For protocol changes, verify your wire formats against the pinned upstream `vesc_tool` and `bldc` firmware oracles in `tools/compat/`.

## Hardware safety guidelines

- Never bypass spin-safety confirmations, baseline checks, backup prompts, or readback verification for physical controller mutations.
- Preserve firmware-specific field layouts, units, signedness, bounds, and untouched configuration bytes.
- Test destructive or motor-spinning flows against `crates/virtual-controller` first, and always test physical hardware on a current-limited bench with wheels/propellers clear.

## Licensing

By submitting a pull request, you agree that your contributions will be licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** as stated in [LICENSE](LICENSE).
