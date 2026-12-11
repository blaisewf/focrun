# Controller Studio

Controller Studio is a local-first VESC-compatible workbench. Use [ROADMAP.md](ROADMAP.md) for the delivery checklist, the [upstream inventory](docs/upstream-inventory.md) for pinned behavior and formats, and the [platform status](docs/platform-status.md) for verification evidence.

## Where changes belong

- `crates/controller-core` owns protocol framing, wire codecs, schema and configuration handling, telemetry decoders, and file formats. Keep it portable to WebAssembly.
- `crates/controller-host` owns native device transports. The CLI and Tauri host share it. `crates/virtual-controller` provides repeatable fixtures and simulation.
- `crates/controller-wasm` exposes the shared core to the workbench. Keep device framing and configuration serialization in Rust so web and native callers use the same rules.
- `apps/workbench` contains the static Next.js interface and its Tauri wrapper. Read the relevant docs under `apps/workbench/node_modules/next/dist/docs/` for the installed Next.js version before changing framework code. Keep the static export usable without a server API.
- `resources` contains schema assets and simulator fixtures. Check the existing import and compatibility tools in `tools/compat` before updating upstream-derived data.

## Controller compatibility

- Check changes against the pinned upstream implementation and test the new behavior with the simulator. Preserve firmware-specific field layouts, units, signedness, bounds, and untouched configuration bytes.
- Keep physical mutations behind the existing qualification gates. Exercise configuration writes, motor detection, firmware updates, and writable SD operations in the simulator until the corresponding firmware, hardware, and transport pass qualification.
- Check command routing and response correlation when changing a transport. Preserve cancellation and timeout behavior and verify writes with readback where the protocol supports it.
- Record evidence in the roadmap or platform status when coverage changes. Browser mocks, virtual controllers, native builds, and physical-device tests cover different parts of the release matrix.

## Workbench and distribution

- Keep the interface dark with the grouped sidebar, mobile drawer, and framed workspace. Make controls easy to find, keep keyboard focus visible, and put help beneath the control it describes. Maintain phone and widescreen layouts.
- Use `rounded-lg` in markup and `--radius-lg` in CSS for interface surfaces and controls. Use the original transparent SVG for the workbench logo.
- Keep browser hardware capabilities feature-detected. Use native transport adapters for platform APIs. The web worker and iPhone WebView use the same serialized WASM runtime.
- Follow the [mobile and website build guide](docs/mobile-and-web.md) for Android, iPhone, and installable web previews. Keep public releases, mobile preview builds, and signing settings in their respective workflows.
- Use this root guide for the entire monorepo. Next.js's duplicate agent-file generation is disabled.

## Checks

From the repository root, run the checks relevant to the change.

```sh
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
cargo check --locked --target wasm32-unknown-unknown -p controller-wasm
```

With the matching `wasm-bindgen` CLI and browser dependencies installed, verify the production workbench.

```sh
npm --prefix apps/workbench ci
npm --prefix apps/workbench run build
npm --prefix apps/workbench run test:static
npm --prefix apps/workbench run test:mobile-web
npm --prefix apps/workbench run test:mobile-web -- --webkit
```

For changes to the native host, build from `apps/workbench` with `npm run tauri -- build --no-bundle -- --locked`. For protocol changes, run the relevant upstream oracle from `tools/compat` in addition to the Rust suite. See the [README](README.md) for SDK and tool setup.
