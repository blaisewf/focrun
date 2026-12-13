# Controller Studio

[![Compatibility](https://github.com/blaisewf/controller-studio/actions/workflows/compatibility.yml/badge.svg)](https://github.com/blaisewf/controller-studio/actions/workflows/compatibility.yml)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/License-GPL--3.0--or--later-blue.svg)](LICENSE)

A local-first workstation for VESC®-compatible motor controllers. Watch live speed and current, run single or multi-CAN FOC motor setup, edit and verify firmware-specific settings, flash firmware or recover boards over SWD, and inspect logs from one workspace. The desktop app, mobile apps, static web app, and CLI share one Rust core.

![Controller Studio dark cockpit dashboard showing the Quick-Connect Launchpad, grouped sidebar navigation, and instrument gauges](docs/images/dashboard.png)

**[Try Web App](https://controller-studio-one.vercel.app)** · [Quick start](#quick-start) · [CLI](#command-line) · [Tests](#tests-and-compatibility) · [Releases](#releases) · [Roadmap](ROADMAP.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

**Ready for real VESC hardware.** Connect directly over native USB/Serial (with port auto-detection), Web Serial, Web Bluetooth, WebSocket Bridge, TCP, UDP (with LAN discovery), VESC TCP Hub, or CAN forwarding. All configuration writes verify the controller baseline, save an automatic local backup, check the write acknowledgement, and verify readback (reporting any hardware-clamped parameters).

## What you can do

| Workflow | Available in Studio |
| --- | --- |
| Dashboard & Live Strip | Bipolar regen/discharge current gauges, thermal-aware temperature arcs, speed/power/duty/battery/consumption/trip dials, Quick-Connect Launchpad when disconnected, and a persistent Live Hardware Strip with global **E-Stop** across all workspaces. |
| New Device Setup | Read controller identity and motor configuration, enter drivetrain details, run single-motor FOC R/L & flux detection (`COMM_DETECT_MOTOR_R_L`, `COMM_DETECT_MOTOR_FLUX_LINKAGE_OPENLOOP`), **All-CAN Auto FOC** (`COMM_DETECT_APPLY_ALL_FOC`), optional Hall/Encoder detection, low-duty **Motor Direction Check** with one-click `m_invert_direction` staging, and verified write review. |
| Configuration | Compact 2-tier command ribbon across all 76 official firmware schemas and custom device configs, inline documentation, `Was <value>` diff badges with 1-click per-parameter revert, XML import/export, backups, vehicle profiles, and readback-verified writes (`SET_MCCONF`, `SET_APPCONF`, `SET_CUSTOM_CONFIG`). |
| Telemetry & Motor Controls | Bounded live plots, local CSV recording, armed motor bench controls (Duty, Current, Brake, eRPM, Handbrake, Position) with amber safety banner and E-Stop (`COMM_MOTOR_ESTOP`), and `COMM_SAMPLE_PRINT` phase waveform capture with Hann-windowed FFT and FIR low-pass filtering. |
| Diagnostics, Terminal & CAN | BMS cell balance charts and live BMS controls, IMU attitude horizon and calibration, ride stats reset, live offline **Web-Mercator GNSS position maps**, PPM/ADC range capture, VESC Terminal with live `COMM_PRINT` streaming, CAN node discovery/forwarding, `.dbc` frame decoding, live CAN bus monitor with CSV trace export, and `COMM_CAN_FWD_FRAME` transmission. |
| Setup & Tools | Battery cutoff and drivetrain gearing calculators, PMSM/FOC motor comparison modeling (torque/power/efficiency curves), and NRF remote pairing (`COMM_NRF_START_PAIRING`). |
| Firmware, SWD & Backups | Hardware-to-image match check (`exact` / `family` / `mismatch` protection), searchable VESC board catalog, single & **All-CAN application/bootloader** flashing, **Black Magic SWD recovery programmer** (`COMM_BM_*`), atomic single/multi-CAN backups, offline archive import, and legacy VESC Tool INI recovery. |
| Logs & SD Card | Play and scrub CSV logs with range windows, offline **GPS route track map** (color-coded by speed, current, or altitude), browse controller SD directories, download, analyze CSVs directly, create folders, delete, and upload with byte-for-byte readback. |
| LispBM, Packages & QML | Widescreen split LispBM editor + VM stats/REPL/live print stream, chunked upload/start/stop/erase, `.vescpkg` builder/inspector/installer, Device QML read/edit/upload/erase, and a **sandboxed live QML UI runner** with VESC bindings and unsupported Qt module reporting. |

Use the [platform status matrix](docs/platform-status.md) for verified hardware and platform coverage. The [upstream inventory](docs/upstream-inventory.md) records the VESC Tool behaviors and formats that the rewrite tracks.

## Quick start

Install [stable Rust](https://rustup.rs/) and [Node.js 24](https://nodejs.org/). Native development also needs the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
cd apps/workbench
npm ci
npm run build
```

The static export is in `apps/workbench/out`. From `apps/workbench`, run `python -m http.server 3000 --bind 127.0.0.1 --directory out` and open [the local app](http://127.0.0.1:3000). Click **Connect** in the sidebar to connect over USB/Serial, Web Serial, Bluetooth LE, TCP, or UDP. Use the sidebar to switch workspaces, select **New Device Setup** for guided FOC motor setup, or press **Ctrl+K** / **⌘K** to jump to parameter search.

For a native development window, run `npm run tauri -- dev` from `apps/workbench`. To build the local native executable without an installer, run `npm run tauri -- build --no-bundle -- --locked`.

The web app caches its code and schema catalog after the first successful load. It keeps drafts, profiles, backups and recordings on your device. Browser transport availability depends on the browser and OS. The shell and Dashboard follow the host language preferences through the [message catalog](apps/workbench/locales/en.json). English is the available translation and fallback.

## Website and phones

The website can be installed from supported browsers and used offline after its first successful load. Android and iPhone use the same workbench in Tauri. See the [mobile and website build guide](docs/mobile-and-web.md) for SDK requirements, build commands, and connection support.

## Command line

From the repository root, start the simulator. It listens on local IPv4 loopback and includes a forwarded controller at CAN node 7.

```sh
cargo run --locked -p controller-cli -- simulate
```

In another terminal, try a firmware read, a diagnostic snapshot, or a file download.

```sh
cargo run --locked -p controller-cli -- firmware-version 127.0.0.1:65102
cargo run --locked -p controller-cli -- firmware-version 127.0.0.1:65102 --can 7 --json
cargo run --locked -p controller-cli -- can-scan 127.0.0.1:65102
cargo run --locked -p controller-cli -- telemetry 127.0.0.1:65102 --can 7
cargo run --locked -p controller-cli -- diagnostics 127.0.0.1:65102 adc --can 7
cargo run --locked -p controller-cli -- sd-list 127.0.0.1:65102 /logs
cargo run --locked -p controller-cli -- sd-download 127.0.0.1:65102 /logs/session.csv session.csv
cargo run --locked -p controller-cli -- read-lisp 127.0.0.1:65102 controller-program.lbm
cargo run --locked -p controller-cli -- read-qml 127.0.0.1:65102 application controller-application.qml
```

The CLI also supports XML configuration export and comparison, offline battery and drivetrain calculators, staged firmware packing, simulated updates, and LispBM and QML package tools. Run `cargo run --locked -p controller-cli -- --help` for the full command list.

```sh
cargo run --locked -p controller-cli -- battery-cutoff 12
cargo run --locked -p controller-cli -- drivetrain 14 120 21000 15 45
```

The drivetrain example uses 14 motor poles, a 120 mm wheel, 21,000 eRPM, and 15 and 45 teeth at the motor and wheel.

### Native serial and automation

On Linux, macOS and Windows, `serial-ports` lists device paths and optional USB labels as JSON. Use a listed path in place of `/dev/ttyACM0`, for example `COM3` on Windows. The serial commands default to 115,200 baud. `--can` forwards the read to a single node through the connected controller.

```sh
controller-cli serial-ports
controller-cli firmware-version-serial /dev/ttyACM0 --json
controller-cli telemetry-serial /dev/ttyACM0 --can 7
```

| Commands | Output on success |
| --- | --- |
| `firmware-version`, `firmware-version-udp`, `firmware-version-serial`, `can-version` | Identity text by default. `--json` emits an identity object with `null` for absent optional fields. |
| `serial-ports`, `can-scan`, `sd-list`, `legacy-backups` | JSON arrays for ports, node IDs, directory entries, and legacy backup metadata. A successful empty list is `[]`. `legacy-backups --extract` emits XML instead. |
| `telemetry`, `telemetry-serial`, `diagnostics`, `config-diff`, `battery-cutoff`, `drivetrain`, `package-info` | One JSON document. `config-diff` uses a successful exit for both changed and unchanged inputs. Check `changes` and `unknown_xml_changes` for differences. |
| `read-config`, `read-custom-config` | Configuration XML on stdout. |
| `sd-download`, `read-lisp`, `read-qml`, `pack-firmware`, `pack-lisp`, `build-package` | A new output file. Existing output paths are rejected. |
| `simulate`, `simulate-udp`, `simulate-update` | The first two print their loopback address and keep serving until stopped. `simulate-update` reports verified bytes and exits after testing the virtual bootloader. |

Exit code `0` indicates success, `1` indicates a failed operation, and `2` indicates invalid command usage. Errors go to stderr. Automation should check the exit code before consuming stdout or a generated file.

### Recover VESC Tool backups

Select the matching firmware schema in **Configuration**, then open **Draft tools → Backups → Open VESC Tool settings**. Choose an entry and restore it into the current draft. The review shows the recovered changes and any fields outside the schema. For a custom configuration, open the matching custom schema first.

`legacy-backups` reads the `configurationBackups` array in a VESC Tool Qt INI settings file. On a Linux installation with the default settings directory, that file is usually `~/.config/VESC/VESC Tool.conf`. The command lists backup indices, names and UUIDs. Use an index to extract the original `motor`, `app` or `custom` XML.

```sh
controller-cli legacy-backups ~/.config/VESC/'VESC Tool.conf'
controller-cli legacy-backups ~/.config/VESC/'VESC Tool.conf' --extract 1 motor > recovered-motor.xml
```

The legacy file stores a configuration format version. Use the original controller's firmware version and custom schema to interpret the settings. Direct Windows Registry and macOS preferences migration are tracked in the [roadmap](ROADMAP.md).

### QML package descriptors

The optional Linux evaluator requires CMake, Qt 6 Quick development and runtime modules, and Bubblewrap. It evaluates a selected package descriptor in an isolated process. QML application rendering and device-hosted scripts are tracked separately in the [roadmap](ROADMAP.md).

```sh
cmake -S tools/qml-host -B target/qml-host -DCMAKE_BUILD_TYPE=Release
cmake --build target/qml-host
cargo run --locked -p controller-cli -- build-package /path/to/pkgdesc.qml /path/to/output.vescpkg
```

Set `QML_DESCRIPTOR_EVALUATOR` to an installed evaluator path when running outside this repository. For descriptors with a compatibility predicate, the standalone evaluator accepts a JSON firmware identity as its second argument. See the [package and QML inventory](docs/upstream-inventory.md).

## Repository layout

| Path | Responsibility |
| --- | --- |
| [controller-core](crates/controller-core) | Framing, commands, schemas, configuration codecs, telemetry, setup and firmware formats |
| [controller-host](crates/controller-host) | Native serial, TCP, UDP, VESC TCP Hub, LAN discovery, and Linux SocketCAN |
| [virtual-controller](crates/virtual-controller) | Repeatable motor telemetry, simulated CAN targets and a virtual bootloader |
| [controller-cli](crates/controller-cli) | Headless device and file workflows |
| [controller-wasm](crates/controller-wasm) | WebAssembly bindings to the shared core and simulator |
| [workbench](apps/workbench) | Next.js static UI, Tauri host, and browser adapters |
| [landing](apps/landing) | Standalone Astro + Tailwind marketing & interactive showcase site (deployable separately on Vercel) |
| [resources](resources) and [compatibility tools](tools/compat) | Firmware schema catalog, simulator fixtures, and pinned upstream comparisons |

See the [architecture](docs/architecture.md) for the platform boundaries and the [benchmark results](docs/linux-release-benchmark.md) for measured Linux startup, idle resources and executable size.

## Tests and compatibility

```sh
cargo test --locked --workspace
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo check --locked --target wasm32-unknown-unknown -p controller-wasm
cd apps/workbench
npx playwright install chromium
npm run build
npm run test:static
```

The Rust suite covers malformed frames, historical firmware replies, schema round trips, exact preservation of unedited config bytes, stale writes, CAN, firmware staging and simulated recovery. CLI integration tests exercise loopback transports, outputs, error reporting and preservation of existing files. The [firmware oracle](tools/compat/check_diagnostics.py) checks CLI identity output against replies generated by the original firmware source for 3.55, 5.03, 6.00 and the pinned development revision. Chromium drives the static export at phone and desktop widths, including offline reload, motor setup, telemetry recording, log playback, verified virtual SD uploads and mocked device transports.

[Compatibility CI](.github/workflows/compatibility.yml) runs Rust checks on Linux, macOS and Windows. It also compares Rust output against pinned upstream Qt and firmware code and exercises the production web export. The [compatibility tools](tools/compat) can run those comparisons locally with Python 3, C and C++ compilers, Git, and Qt 6 development libraries.

## Releases

The [release workflow](.github/workflows/release.yml) builds these artifacts.

| Target | Downloads |
| --- | --- |
| Linux x64 | Debian package, AppImage and CLI ZIP |
| Windows x64 | NSIS installer and CLI ZIP |
| macOS Intel and Apple silicon | DMG and CLI ZIP for each architecture |
| Web | Static ZIP with the WebAssembly build and schema catalog |
| Source | Versioned tarball with build instructions, dependency locks and notices |

A manual run assembles downloadable workflow artifacts. Enable **Prepare draft** in that run, or push a matching version tag such as `v0.1.0`, to prepare a **draft prerelease** after the builds and tests pass. Each draft includes SHA-256 checksums and the complete asset set. See the [preview release notes](docs/public-preview.md) for what to try and current limits. Native mobile preview builds use a [separate workflow](.github/workflows/mobile-preview.yml).

## License and attribution

Controller Studio is licensed under the [GPL-3.0-or-later](LICENSE). It uses the official configuration schema assets and implements formats from VESC® Tool and VESC firmware, copyright Benjamin Vedder and contributors. Release packages carry the [distribution notices](apps/workbench/public/NOTICES.txt) and the font license where applicable. VESC® is a registered trademark of Benjamin Vedder. [Pinned upstream revisions](docs/upstream-inventory.md).
