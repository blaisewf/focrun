# Migration roadmap

Use the [upstream inventory](docs/upstream-inventory.md) as the release checklist. Track each behavior by upstream entry point, protocol/format, firmware range, hardware/device class, platform/transport, test evidence and residual limitation. Keep `planned`, `simulated`, `upstream-verified`, and `hardware-verified` distinct. A desktop pass does not promote a mobile or web cell. Any exposure to legacy workflows requires preserving file formats and command semantics. Release parity remains open while any supported upstream workflow lacks a verified direct or compatible local path.

| Stage | Deliverable | Exit evidence |
| --- | --- | --- |
| 0. Baseline | Pin source, generate source census, document feature scope and design. Bring up Qt and firmware test oracles. | Reproducible revisions, audited inventory, byte vectors for valid and malformed framing and an initial differential benchmark. |
| 1. Read-only link | Framing, byte codecs, identity, terminal and telemetry reads, actor, simulated link, desktop adapters and browser/mobile capability spikes. Initialize static frontend and both host boundaries. | Qt and firmware transcript fixtures, fuzzed frame chunks, host/reconnect tests, compile the same core to WebAssembly, check static export and Linux Tauri package. |
| 2. Configuration and setup | Load every XML variant and custom schemas, implement wire codecs, import/export, search/help, review/validation, backups/restore, profiles, calculators and guided setup. | Byte comparisons for default and non-default values across 3.x, 4.x, 5.x, 6.x, 7.x, 8.x, including all catalog schemas. Malformed and historical fixtures, simulated target changes and per-node write/cancel/readback. Bench work gated by staging. |
| 3. Diagnostics and performance | Realtime charts, statistics, ride logging, BMS, GNSS/IMU, sampled data, SD files, log analysis, DBC, direct and forwarded CAN, native TCP/UDP and hub, optional local web gateway. | Replay the same sessions through both applications. Compare results and record effective sampling, UI frame times, memory, startup, binary/asset size on representative platforms. |
| 4. Firmware and programming | Archives, BIN/HEX, staged app and bootloader, SWD, ESP, multi-CAN and recovery. | Original pack/upload comparison. Virtual target, offset and image validation, reset/disconnect/cancellation cases, then isolated sacrificial boards for each target class. |
| 5. Script and package ecosystem | LispBM source/import/bytecode/REPL, display tooling, QML host compatibility, package catalogs/build/install, CLI and templates. | Existing scripts and packages run unmodified on promised hosts. Permission and resource limits covered. Real packages exercise unsupported-module detection and optional fallback. |
| 6. Cross-platform release | Run Windows, Linux, macOS, Android, iOS and web matrix by feature. Resolve mobile runtime/distribution and compatibility exceptions. Ship migration tools, help and release/source artifacts. | Behavior, accessibility and performance recorded per platform. All unresolved limitations visible in the matrix. Independent product identity and source/license artifacts verified. |

## Delivery checklist

### 0. Baseline

- [x] Pin upstream Tool, firmware and package source and record their roles.
- [x] Audit the upstream app, protocol, schema resources, formats, QML host and CLI surface.
- [x] Define architecture, platform adaptations, licensing, and parity gates.
- [x] Compare framing against the pinned Qt host and firmware packet implementations.
- [x] Record repeatable codec benchmarks and add compatibility checks to CI.
- [x] Measure the optimized framing codec against both the pinned Qt host and the previous Studio build, with output validation on every timed trial.
- [x] Compare framing against the pinned development firmware and released firmware 3.55, 5.03 and 6.00. Verify each default 512-byte limit and exercise 128-byte and 1,024-byte builds of the pinned firmware.
- [ ] Extend command and hardware-limit fixtures across additional firmware and board families. Qualify packet limits on representative controllers.
- [x] Build the pinned upstream Linux application and record a reproducible release baseline for window mapping, idle resources and executable size.

### 1. Read-only link and application shell

- [x] Implement bounded streaming framing and the firmware identity reply codec in Rust.
- [x] Compile the portable core and virtual controller for `wasm32-unknown-unknown`.
- [x] Implement in-process and loopback TCP simulation for local and CAN-forwarded firmware identity.
- [x] Add headless CLI entry points for the simulator and TCP firmware identity queries.
- [x] Verify identity against the original `COMM_FW_VERSION` cases for 3.55, 5.03, 6.00 and pinned development firmware. Cover direct and CAN-forwarded replies, second-motor identity, optional fields and truncated data through the CLI.
- [ ] Complete capability negotiation and per-connection request handling across transports and device classes.
- [x] Add typed motor/setup telemetry and a deterministic virtual plant.
- [x] Port VESC synchronous terminal commands and `COMM_PRINT` replies across the Rust core, simulator, CLI and Studio Terminal workspace.
- [ ] Port reconnect scenarios and general transport fault injection.
- [x] Build the static Next.js/Tauri 2 configuration shell with typed transport interfaces, a dark palette, a grouped desktop sidebar, a mobile navigation drawer, and framed workspaces. Browser smoke-tested at phone and widescreen widths. Linux Tauri release binary built.
- [x] Build the WebAssembly worker for configuration, framed device reads, telemetry and simulation. Verify Web Serial and Web Bluetooth with browser API mocks.
- [x] Connect by device identity for tools access without requesting a motor configuration. Exercise tools-only connection in the browser transport tests.
- [x] Exercise the native USB/serial adapter using a Linux pseudo-terminal.
- [ ] Qualify physical desktop serial and BLE, Android USB host/BLE and iOS BLE/local network access.

### 2. Configuration and setup

- [x] Import all 76 official schema assets. Parse custom XML and Qt-compressed schemas with bounds and preserve editor and wire metadata.
- [x] Read indexed custom schemas and configurations over the shared links. Verify a multi-chunk virtual device response through the CLI and browser.
- [x] Verify signatures and default/modified binary payloads for all bundled revisions and a custom fixture against the pinned Qt host.
- [x] Ship dynamic forms, search across motor and application schemas at the selected firmware version, upstream parameter help and initial min/max and paired-limit validation.
- [x] Show schema help, defaults and editor limits directly beneath each parameter. Explain supported actions before they run and include parameter guidance and unmapped fields in change review.
- [x] Format schema paragraphs, lists, and option sections. Keep selected option guidance inline and use accordions for additional documentation and parameter subgroups.
- [ ] Expand reviewed guidance and cross-parameter validation to the complete hardware and firmware matrix.
- [x] Implement XML import/export, offline draft persistence, snapshots, diffs, local backups and restore to a draft. Verify reviewed writes and readback in the simulator.
- [x] Preserve unedited configuration wire bytes and verify parameter limits at the encoded precision before building a write.
- [x] Store local vehicle profiles with firmware-specific motor and application settings. Load either for comparison against a compatible snapshot or its schema defaults.
- [x] Recover legacy VESC Tool backups from Qt INI settings in the app and CLI. Exercise offline draft review, and compare CLI recovery of motor, application and custom files with a fixture from Qt and the pinned LZO encoder.
- [x] Port real-device configuration writes (`SET_MCCONF`, `SET_APPCONF`, `SET_CUSTOM_CONFIG`) with baseline verification, automatic local backup, acknowledgement check, and byte-for-byte readback across all transports (Native USB/Serial, TCP/UDP, Web Serial, Web Bluetooth, CAN forwarding).
- [ ] Port native Windows Registry and macOS preferences migration and validate configuration writes on representative physical controller benches.
- [x] Port the battery cutoff preset and drivetrain gearing calculations. Support custom cutoff voltages, signed speed estimates and offline CLI output. Stage calculated motor settings at the selected firmware’s precision for review.
- [x] Read PPM pulse width, both ADC channels and the Nunchuk axis in the simulator. Match the pinned firmware’s input reply layouts and exercise monitoring in the app.
- [x] Capture PPM and ADC endpoints and choose a measured neutral or midpoint. Stage both ADC channels when selected and check all ranges at firmware wire precision. Verify capture and review with the simulator.
- [x] Add a New Device Setup wizard with identity and configuration reads, vehicle details, real FOC detection (`COMM_DETECT_MOTOR_R_L`, `COMM_DETECT_MOTOR_FLUX_LINKAGE_OPENLOOP`), All-CAN Auto FOC (`COMM_DETECT_APPLY_ALL_FOC`), optional Hall/Encoder sensor detection (`COMM_DETECT_HALL_FOC`, `COMM_DETECT_ENCODER`), low-duty Motor Direction Check + `m_invert_direction` staging, spin-safety confirmation, and verified write review with clamped-field reporting.
- [x] Port PMSM/FOC motor comparison modeling and NRF remote pairing (`COMM_NRF_START_PAIRING`) in Setup & tools.
- [ ] Qualify automatic motor detection, direction checks, multi-CAN detection, and guided IMU/input setup on representative physical benches.

### 3. Diagnostics, telemetry and local networking

- [x] Decode full and selective motor/setup telemetry. Plot bounded live motor history and show fault codes.
- [x] Add a live home dashboard with speed and current gauges, vehicle readings, and a clean disconnected startup state (no simulation chrome in production release UI). Verify offline rendering and hardware read paths with mocked browser and native Tauri transports.
- [x] Decode and display read-only BMS, IMU, ride statistics and GNSS snapshots. Verify legacy optional fields and selective layouts against pinned firmware buffer fixtures.
- [x] Port BMS cell balance charts and live BMS controls, IMU attitude indicator and calibration (`COMM_GET_IMU_CALIBRATION`), ride statistics reset (`COMM_RESET_STATS`), armed motor bench controls and always-available E-Stop (`COMM_SET_*`, `COMM_MOTOR_ESTOP`), real sampled phase waveforms (`COMM_SAMPLE_PRINT`) with Hann-windowed FFT and FIR low-pass filtering, and offline-first Web-Mercator GNSS route maps across Diagnostics and Log Analysis.
- [ ] Qualify diagnostic reads, BMS controls, IMU calibration, motor drive controls, and sampled waveforms on physical hardware.
- [x] Open realtime and controller CSV logs with local parsing, missing-value handling and extrema-preserving plots.
- [x] Record motor telemetry locally, reopen it offline and export it as a realtime CSV.
- [x] Browse paginated SD directories, download files and open controller CSV logs directly from the app. Verify file bytes against the virtual device fixture.
- [x] Port real-device SD uploads, folder creation and deletion across all transports, matching pinned Qt Tool and Express command layouts with chunk acknowledgement and byte-for-byte readback verification.
- [ ] Qualify SD uploads, overwrite, recursive deletion, cancellation and recovery on hardware. Expose compatible CLI write workflows after qualification.
- [x] Scrub and play timestamped logs against the original sample rows. Scrub untimed logs by row. Compare cursor selection with the upstream first-sample-at-or-after rule.
- [x] Restrict log charts, playback and scrubbing to a time or sample range. Select the original rows before downsampling and allow resetting the full log.
- [ ] Record all upstream log channels and controller-initiated logger streams. Port saved ride tracks, map display, and remaining analysis tools.
- [x] Implement Classic CAN fragmentation and the Linux SocketCAN read adapter.
- [x] Scan for CAN nodes from a connected gateway and switch the active configuration read target. Verify direct and forwarded targets in the simulator.
- [x] Port VESC extended CAN status frame decoding (`CAN_PACKET_STATUS` through `STATUS_6`), `COMM_CAN_FWD_FRAME` transmission/decoding, live CAN bus monitor with CSV trace export, unsolicited `COMM_PRINT`/`COMM_LISP_PRINT` streaming, and a pure-Rust `.dbc` parser and signal decoder in the core, CLI and CAN Bus workspace.
- [ ] Qualify CAN discovery and routing on physical devices.
- [x] Implement TCP, UDP, WebSocket Bridge, VESC TCP Hub (`VESCTOOL:<id>:<pass>`), and LAN UDP broadcast discovery (`controller_discover_lan`).
- [ ] Qualify production TCP/UDP bridging, LAN discovery and Hub compatibility on representative physical networks.
- [x] Compare Linux release window mapping, idle CPU and PSS, and stripped executable size with the original app.
- [x] Measure first dashboard reading, first Configuration open and demand-loaded JavaScript across Studio releases. Publish raw browser trials alongside the native and codec results.
- [ ] Compare time to usable UI, install sizes, sustained CPU and memory, data loss and chart frame times across platforms.

### 4. Firmware and programming

- [x] Inspect BIN, Intel HEX and staged images. Verify application packing against the original CRC and Heatshrink formats.
- [x] Back up the selected motor controller before firmware work. Verify identity, schema signatures and repeated reads, and save motor, application and advertised custom settings together. Test direct and legacy CAN-forwarded targets and reject changing settings without saving partial data.
- [x] Import a Controller Studio archive offline with the same Rust decoder. Check the original replies against the exported XML and signatures. Open motor and application drafts, and restore custom drafts using the archived schema and wire reply. Verify exact custom XML re-export and reject conflicting archives before storing any settings.
- [x] Back up the direct controller and discovered CAN motor nodes together. Recheck replies and the node list before storing all snapshots in one transaction. Verify selected-route preservation, a changing remote configuration, a changing node list and BMS exclusion.
- [x] Port firmware hardware-to-image matching (`exact` / `family` / `mismatch` override warning), reference VESC hardware catalog, all-CAN application/bootloader broadcast flashing (`COMM_*_ALL_CAN`, `COMM_ERASE_BOOTLOADER*`), and Black Magic SWD recovery programmer (`COMM_BM_*`) across core, simulator, WASM, and Firmware workspace.
- [x] Wire real-device staged firmware flashing (confirmation dialog, flash erase, offset-verified chunk acknowledgements, progress, cancellation, and bootloader reboot) across all full-duplex transports alongside simulator verification.
- [x] Cover the staged header in the erase extent and test recovery from stale or uncorrelated firmware acknowledgements.
- [ ] Qualify older firmware without offset-bearing acknowledgements before enabling transfers along those routes.
- [ ] Qualify direct, multi-CAN, bootloader, and SWD flashing on sacrificial physical boards.

### 5. Script, package and CLI parity

- [x] Preserve LispBM source bundles and file and package import resolution in the CLI.
- [x] Back up stored LispBM programs in the workbench and CLI. Keep the original program and imported bytes, verify chunk lengths and offsets, and compare the size probe, short program and empty slot against pinned firmware buffer fixtures.
- [x] Port LispBM source editing, chunked erase/upload (`COMM_LISP_ERASE_CODE`, `COMM_LISP_WRITE_CODE`), runtime start/stop (`COMM_LISP_SET_RUNNING`), VM statistics (`COMM_LISP_GET_STATS`), and interactive REPL (`COMM_LISP_REPL_CMD` / `COMM_LISP_PRINT`) in the core, simulator, CLI and LispBM workspace.
- [ ] Qualify LispBM reads, uploads, bytecode compilation, REPL and streaming on representative physical hardware.
- [x] Evaluate and build from existing QML descriptors through an isolated Qt Quick process. Verify the pinned 25-descriptor corpus.
- [x] Read and export advertised hardware and application QML slots in the workbench and CLI. Verify the slot IDs, size and offset fields, and compressed source decoding with pinned firmware buffers and both simulator slots.
- [ ] Qualify physical QML reads and uploads, application execution, mobile/WebAssembly hosts and host-specific module capabilities.
- [x] Build local `.vescpkg` archives in the workbench and CLI, inspect/extract package fields, install LispBM/QML package payloads directly to controllers, read/edit/upload/erase Device QML slots (`COMM_QMLUI_ERASE`, `COMM_QMLUI_WRITE`), and run QML interfaces interactively in a sandboxed web-safe QML UI runner with live VESC bindings and unsupported Qt module detection.
- [ ] Qualify full QML execution and online package catalog parity on physical hardware.
- [x] Add optional JSON firmware identity output for TCP, UDP and Linux SocketCAN. Verify the TCP and UDP output on the simulator, including forwarded legacy replies with absent capability fields.
- [x] Document the CLI's JSON, XML, file outputs and exit behavior. Expose native serial enumeration, firmware identity and motor telemetry, and verify direct and CAN-forwarded reads on a Linux pseudo-terminal.
- [ ] Port remaining CLI host adapters and qualify serial, Bluetooth and CAN workflows on physical controllers.
- [x] Export offline XML configuration comparisons as JSON, including changes to fields outside the schema.
- [x] List device SD directories and download files in CLI mode. Verify pagination, length and offsets against the virtual controller.
- [x] Scan CAN from an attached TCP gateway and emit decoded control input diagnostics as JSON.
- [ ] Port remaining CLI config, flash and bootloader, Lisp, packages, writable SD, app data, server/Hub and QML launch flows. Map original flags and document compatibility aliases or migration paths.

### 6. Cross-platform release

- [x] Add an installable web manifest and verify the phone-sized website, shared WASM core, and offline reload in browser automation.
- [x] Add a local WASM runtime for the iPhone app and verify its startup and native command path with mocked Tauri IPC.
- [x] Verify the Android APK for ARM64 and x86-64 and inspect the unsigned iPhone archive from the native mobile preview workflow. [Android build](https://github.com/blaisewf/controller-studio/actions/runs/48677143396/job/149618081988), [iPhone build](https://github.com/blaisewf/controller-studio/actions/runs/48676786715/job/149616844079).
- [x] Cold-start the APK in an Android 16 emulator, exercise the virtual throttle, and read a simulator's identity through native TCP. [Repeat the Android smoke test](docs/mobile-and-web.md#check-the-android-app-in-an-emulator).
- [ ] Boot native builds on supported Android and iPhone versions. Qualify local network permissions, BLE, Android USB host, app resume, and storage.
- [ ] Sign phone builds for development devices and verify TestFlight and Play Store packaging.
- [ ] Publish a verified parity matrix for Windows, Linux, macOS, Android, iOS and web by workflow, route, hardware and firmware.
- [ ] Verify offline behavior, accessible input and charts, safe write and recovery flows, and legacy import/export.
- [x] Apply the Controller Studio product name to the browser and native shell.
- [x] Assemble preview installers, CLI and web archives, corresponding source, checksums, and attribution. Provide an unpublished prerelease workflow and readme for preview users.
- [x] Verify the 0.1.0 draft asset checksums, source commit, Linux window launches and offline web package from the actual downloads. [Verification evidence](docs/platform-status.md).
- [ ] Qualify the signed public desktop and phone packages and publish the verified release matrix.

## Compatibility harness

- Compile unmodified upstream packet code as an executable oracle. Compare encoding, decoded frame sequence, and partial/corrupt/noise handling across chunk boundaries. Add firmware C oracles by product branch and build limit. Retain source pin, fixture generator, expected output and hash. Carry malformed tests separately from intentionally stricter application policies.
- Build standalone codec fixtures for wire floats, config signatures and serialization, command IDs/reply fields, config XML and Qt compression/container formats. Capture defaults and changed fields. Test firmware-specific masks and absent optional fields. Use synthetic controller identities, profiles and logs in the test corpus.
- Differentially replay on the real upstream host where available. Exercise the upstream virtual controller as a peer in addition to the rewrite's virtual controller so producer and consumer do not share the only interpretation. Advance simulation from scripted input and a virtual clock. Add virtual multi-CAN nodes, profile/config state, telemetry and bootloader fault cases. Include fragmented, delayed, reordered, dropped, duplicate, malformed and stale-session replies. Restrict destructive integration runs to isolated simulated targets by default.
- Hardware testing follows simulations. Include pre-production boards for representative controller families, BMS, Express and mobile adapters. Use fixture-specific device identification and a controlled bench before enabling motor output, configuration persistence or flash. Keep local-only smoke flows runnable without USB, network or platform SDKs.
- Keep physical writes disabled until the exact board, firmware and route pass qualification. Bind reviewed configuration changes to the identified device and trusted schema revision. Validate board limits and the staged image's target, address range, and erase extent before generating a physical mutation. Require readback evidence and exercise disconnection and power-loss recovery on a current-limited bench.

## Benchmark protocol

Start with packet encoding and decode throughput at fixed payload sizes and deterministic stream splits. Use both release-built codecs, a shared workload, equal byte counts and result validation. Record compiler, Qt, architecture and run metadata. Report each workload and compare medians from repeated runs. This isolates framing. A separate end-to-end harness will measure cold/warm startup, idle and sustained RSS, CPU, download and install sizes, and UI frame times and raw sample loss for real reference workloads. Measure native and browser releases separately, and record bundled vs optional assets. Include both short BLE-sized reads and batched serial/TCP replay. Establish baselines before making application-wide performance claims.
