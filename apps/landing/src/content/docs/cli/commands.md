---
title: Command Reference
description: Complete reference for every focrun CLI command group with real-world examples.
section: Command Line (focrun)
order: 10
---

Every command below can be invoked with `focrun` (or the legacy `controller-cli` alias).

## Discovery & Link

```sh
focrun ports                                         # List native serial ports (JSON)
focrun discover [--port 65102] [--timeout-ms 800]    # Broadcast UDP LAN discovery
focrun fw TARGET [--can NODE] [--json]               # Query firmware & hardware identity
focrun scan TARGET                                   # Discover CAN bus nodes (JSON array)
focrun can-version can0 7 [--json]                   # Direct Linux SocketCAN query
```

## Telemetry, Diagnostics & Safety Control

```sh
focrun telemetry TARGET [--can NODE] [--watch 250] [--count 10]
focrun diag TARGET <bms|imu|stats|gnss|ppm|adc|nunchuk> [--can NODE]
focrun sample TARGET [--mode now|start|start-now|last] [--samples 64] [--decimation 1]
focrun term TARGET "hw_status" [--can NODE]
focrun estop TARGET [--duration-ms 1000] [--can NODE]
focrun reboot TARGET [--can NODE]
```

- `focrun telemetry` emits one JSON object by default; adding `--watch MS` streams newline-delimited JSON (JSONL) until `--count N` or `Ctrl+C`.
- `focrun sample` captures `COMM_SAMPLE_PRINT` phase waveforms and includes the computed Hann-windowed FFT `peak_frequency_hz` and `peak_magnitude` in its JSON output.
- `focrun estop` sends both `COMM_MOTOR_ESTOP` and a zero-current frame immediately.

## Configuration

```sh
focrun config read TARGET <motor|app> SCHEMA [--can NODE] > current.xml
focrun config write TARGET <motor|app> SCHEMA edited.xml --dry-run [--can NODE]
focrun config write TARGET <motor|app> SCHEMA edited.xml [--can NODE]
focrun config custom TARGET 0 [--can NODE] > custom-slot-0.xml
focrun config diff <motor|app|custom> SCHEMA before.xml after.xml
focrun config backups ~/.config/VESC/'VESC Tool.conf'
focrun config backups ~/.config/VESC/'VESC Tool.conf' --extract 1 motor > recovered.xml
```

`focrun config write` executes the full 4-stage safety protocol: reads live baseline, overlays only your XML changes, re-reads baseline before write, waits for ACK, and verifies every byte on readback (returning any hardware-clamped fields in JSON).

## Firmware & Black Magic SWD

```sh
focrun fw match VESC_60_mk5_6.06.bin 60_mk5          # Check hardware match confidence
focrun fw catalog                                    # List known VESC board families
focrun fw pack firmware.hex firmware.staged.bin      # Pack BIN/HEX into staged image
focrun fw sim firmware.staged.bin [--can 7]          # Verify update in virtual bootloader
focrun swd connect TARGET [--can NODE]               # Attach SWD probe to target MCU
focrun swd read TARGET 0x08000000 64 [--can NODE]    # Read target flash/RAM bytes (JSON hex)
```

## SD Card Files

```sh
focrun sd ls TARGET /logs [--can NODE]
focrun sd get TARGET /logs/session.csv ./session.csv [--can NODE]
focrun sd put TARGET ./notes.txt /logs/notes.txt [--can NODE]
focrun sd mkdir TARGET /bench [--can NODE]
focrun sd rm TARGET /logs/notes.txt [--can NODE]
```

## LispBM, QML & Packages

```sh
focrun lisp read TARGET backup.lbm [--can NODE]
focrun lisp write TARGET script.lisp [--can NODE]
focrun lisp start TARGET [--can NODE]
focrun lisp stop TARGET [--can NODE]
focrun lisp stats TARGET [--can NODE]
focrun lisp repl TARGET "(+ 10 32)" [--can NODE]
focrun lisp pack script.lisp bundled.lbm
focrun qml read TARGET <hardware|application> ui.qml [--can NODE]
focrun pkg info package.vescpkg
focrun pkg build pkgdesc.qml output.vescpkg
```

## Calculators, DBC, Logs & Simulation

```sh
focrun battery-cutoff 12                             # 12S Li-ion preset cutoffs (JSON)
focrun battery-cutoff 18 3.4 3.1                     # Custom per-cell start/end cutoffs
focrun drivetrain 14 120 21000 15 45                 # 14P, 120mm wheel, 21k eRPM, 15:45T
focrun drivetrain 14 120 21000 --ratio 3.0           # Direct ratio syntax
focrun dbc pack.dbc 0x100 50140000 [--extended]      # Decode CAN frame with DBC
focrun log ride.csv                                  # Summarize realtime/controller CSV log
focrun sim [65102]                                   # Start TCP virtual controller (CAN 0+7)
focrun sim-udp [65102]                               # Start UDP virtual controller
```
