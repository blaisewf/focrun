# Controller Studio release benchmarks

## Linux desktop

The VESC Tool 8.00 release build and both Studio release builds ran on the same x86-64 Arch Linux workstation in an isolated Xvfb session with software rendering, a private D-Bus session and networking disabled. Each result is the median of five launches after warmup. Studio before is commit `3faad5f`, and Studio after is `fc8d823`. The [raw observations](linux-release-benchmark.json) include executable hashes.

| Metric | VESC Tool 8.00 | Studio before | Studio after |
| --- | ---: | ---: | ---: |
| Time to mapped window | 1,577 ms | 67 ms | 67 ms |
| CPU after launch, as a share of one core | 8.0% | 212.7% | Below measurement resolution |
| Process-tree PSS after launch | 474 MiB | 588 MiB | 577 MiB |
| Stripped executable size | 23.9 MiB | 9.7 MiB | 9.7 MiB |

Each app was left in its default state. VESC Tool waited for a connection, the previous Studio build ran its automatic demo, and the current build displayed a single parked-simulator reading. Moving the throttle or starting the demo resumes live sampling. The CPU figures measure those default states and do not compare equivalent active telemetry workloads. Software rendering magnifies redraw costs. The current gauge face uses SVG strokes and a shorter needle transition.

The harness polls for a visible window title. Client-side readiness can continue after that point. Each launch uses a fresh application profile with upstream onboarding pre-completed. CPU sampling spans two seconds after eight seconds of settling. Process-tree PSS includes the WebKit subprocesses and apportions shared pages. Executable size includes embedded assets and excludes system libraries, browser engines installed by the OS, optional runtimes, and installer overhead.

## Packet framing

The harness validates each stream against the pinned Qt Packet implementation and compares released firmware framing for 3.55, 5.03, 6.00 and the pinned development firmware. The timed Qt and Rust workloads use identical payloads, chunking and iteration counts. They verify frame counts and output checksums before recording a timing. These measurements isolate codec work.

| Workload | VESC Tool Qt | Studio before | Studio after |
| --- | ---: | ---: | ---: |
| Encode 64 B | 180 ns | 126 ns | 43 ns |
| Encode 512 B | 1,000 ns | 1,050 ns | 356 ns |
| Decode 64 B in 20 B chunks | 330 ns | 146 ns | 53 ns |
| Decode 512 B in 20 B chunks | 1,936 ns | 1,117 ns | 433 ns |
| Decode 512 B in a single chunk | 1,646 ns | 1,029 ns | 343 ns |
| Decode 4,096 B in 1,024 B chunks | 12,631 ns | 8,367 ns | 2,822 ns |

The codec now combines four CRC lookups per block. It uses the same CRC-16/XMODEM polynomial, byte order, and framing validation. The seven-repeat medians came from one pinned CPU on a Ryzen 5 5600, with Rust 1.99.1, GCC 16.2.1 and Qt 6.12.1. The Studio baseline is commit `3faad5f`. [Raw packet timings](framing-benchmark.json).

## Browser start and first Configuration open

| Metric | Studio before | Studio after |
| --- | ---: | ---: |
| Navigation to first simulated vehicle speed | 194.9 ms | 195.1 ms |
| Click Configuration to enabled parameter search | 25.1 ms | 29.3 ms |
| JavaScript requested by first dashboard reading | 692.8 KiB | 635.7 KiB |

Tools outside the Dashboard load on demand, and the Configuration workspace parses help as it is needed. The dashboard requested about 8.2% less JavaScript. First reading was steady and the initial Configuration open took about 4 ms longer. The test uses nine alternating launches in fresh Chromium contexts with service workers blocked to isolate demand-loaded code. The installable site pre-caches the full app and firmware catalog so every included workspace is available offline. The browser figures compare Studio builds because VESC Tool runs in Qt. [Raw browser timings](browser-startup-benchmark.json).

## Reproduce

Build the original release in a separate build directory with Qt 6.12.1, qmake, GCC 16.2.1, and Qt Bluetooth, Positioning, Serial Port, SVG, Core5Compat, Qt Quick and the Qt GUI private headers. GCC needs the compatibility flag for the pinned upstream code's UTF-8 literals. Install the libraries for your environment or provide qmake with their module, include and linker paths.

```sh
git clone https://github.com/vedderb/vesc_tool.git ../upstream-tool
git -C ../upstream-tool checkout --detach 6ef2e7a325dc322f9c39d25938be318b775e2861
mkdir -p ../upstream-build
(cd ../upstream-build && qmake6 ../upstream-tool/vesc_tool.pro 'QMAKE_CXXFLAGS+=-fno-char8_t' && make -j4)
npm --prefix apps/workbench run tauri -- build --no-bundle
```

The measured Studio build used Rust 1.99.1 and WebKitGTK 2.54.4. With Python 3.11 or later, Xvfb, xdotool, Bubblewrap, D-Bus and binutils available, run the harness from the Studio checkout.

```sh
runtime="$(mktemp -d)"
XDG_RUNTIME_DIR="$runtime" xvfb-run -a -s '-screen 0 1440x1000x24 -nolisten tcp' \
  bwrap --unshare-net --bind / / --dev /dev --proc /proc -- dbus-run-session -- \
  python3 tools/compat/bench_apps.py ../upstream-build/vesc_tool_8.00 \
  apps/workbench/src-tauri/target/release/controller-workbench \
  --upstream-revision 6ef2e7a325dc322f9c39d25938be318b775e2861
```

Pass `--studio-baseline PATH` to include a prior Tauri executable in the same trials. The packet and browser comparisons take a release-built `packet_oracle` and static export from the previous checkout.

```sh
python3 tools/compat/check.py ../upstream-tool \
  --benchmark-json target/framing-benchmark.json \
  --baseline-packet-oracle /path/to/previous/packet_oracle --repeats 7
node apps/workbench/scripts/bench-startup.mjs \
  /path/to/previous/out apps/workbench/out 9 > target/browser-startup-benchmark.json
```
