# Linux release benchmark

This reference run compares the VESC Tool 8.00 desktop release build at the pinned revision and the Controller Studio Tauri 2 release build. Both executables ran on the same x86-64 Arch Linux workstation in an isolated Xvfb session with software rendering, a private D-Bus session and networking disabled. Each result is the median of five launches after warmup. The [raw observations](linux-release-benchmark.json) include executable hashes. The Studio build used for this run predates the CLI SD feature.

| Metric | VESC Tool 8.00 | Controller Studio |
| --- | ---: | ---: |
| Time to mapped window | 1,755 ms | 70 ms |
| Idle CPU as a share of one core | 8.9% | Below measurement resolution |
| Idle process-tree PSS | 487 MiB | 529 MiB |
| Stripped executable size | 23.9 MiB | 9.6 MiB |

The harness polls for a visible window title. Client-side schema initialization and readiness can continue after that point. Each launch uses a fresh application profile with upstream onboarding pre-completed. CPU sampling spans two seconds after eight seconds of settling and uses Linux process ticks. Process-tree PSS includes the WebKit subprocesses and apportions shared pages. Executable sizes include embedded assets and exclude system libraries, browser engines installed by the OS, optional runtimes, and installer overhead. The two apps currently cover different feature sets.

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
