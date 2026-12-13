---
title: Command Reference
description: Complete reference for every cs / controller-studio CLI command group with real-world examples.
section: Command Line (cs)
order: 10
---

Every command below can be invoked with either `cs` or `controller-studio`.

## Discovery & Link

```sh
cs ports                                         # List native serial ports (JSON)
cs discover [--port 65102] [--timeout-ms 800]    # Broadcast UDP LAN discovery
cs fw TARGET [--can NODE] [--json]               # Query firmware & hardware identity
cs scan TARGET                                   # Discover CAN bus nodes (JSON array)
cs can-version can0 7 [--json]                   # Direct Linux SocketCAN query
```

## Telemetry, Diagnostics & Safety Control

```sh
cs telemetry TARGET [--can NODE] [--watch 250] [--count 10]
cs diag TARGET <bms|imu|stats|gnss|ppm|adc|nunchuk> [--can NODE]
cs sample TARGET [--mode now|start|start-now|last] [--samples 64] [--decimation 1]
cs term TARGET "hw_status" [--can NODE]
cs estop TARGET [--duration-ms 1000] [--can NODE]
cs reboot TARGET [--can NODE]
```

- `cs telemetry` emits one JSON object by default; adding `--watch MS` streams newline-delimited JSON (JSONL) until `--count N` or `Ctrl+C`.
- `cs sample` captures `COMM_SAMPLE_PRINT` phase waveforms and includes the computed Hann-windowed FFT `peak_frequency_hz` and `peak_magnitude` in its JSON output.
- `cs estop` sends both `COMM_MOTOR_ESTOP` and a zero-current frame immediately.

## Configuration

```sh
cs config read TARGET <motor|app> SCHEMA [--can NODE] > current.xml
cs config write TARGET <motor|app> SCHEMA edited.xml --dry-run [--can NODE]
cs config write TARGET <motor|app> SCHEMA edited.xml [--can NODE]
cs config custom TARGET 0 [--can NODE] > custom-slot-0.xml
cs config diff <motor|app|custom> SCHEMA before.xml after.xml
cs config backups ~/.config/VESC/'VESC Tool.conf'
cs config backups ~/.config/VESC/'VESC Tool.conf' --extract 1 motor > recovered.xml
```

`cs config write` executes the full 4-stage safety protocol: reads live baseline, overlays only your XML changes, re-reads baseline before write, waits for ACK, and verifies every byte on readback (returning any hardware-clamped fields in JSON).

## Firmware & Black Magic SWD

```sh
cs fw match VESC_60_mk5_6.06.bin 60_mk5          # Check hardware match confidence
cs fw catalog                                    # List known VESC board families
cs fw pack firmware.hex firmware.staged.bin      # Pack BIN/HEX into staged image
cs fw sim firmware.staged.bin [--can 7]          # Verify update in virtual bootloader
cs swd connect TARGET [--can NODE]               # Attach SWD probe to target MCU
cs swd read TARGET 0x08000000 64 [--can NODE]    # Read target flash/RAM bytes (JSON hex)
```

## SD Card Files

```sh
cs sd ls TARGET /logs [--can NODE]
cs sd get TARGET /logs/session.csv ./session.csv [--can NODE]
cs sd put TARGET ./notes.txt /logs/notes.txt [--can NODE]
cs sd mkdir TARGET /bench [--can NODE]
cs sd rm TARGET /logs/notes.txt [--can NODE]
```

## LispBM, QML & Packages

```sh
cs lisp read TARGET backup.lbm [--can NODE]
cs lisp write TARGET script.lisp [--can NODE]
cs lisp start TARGET [--can NODE]
cs lisp stop TARGET [--can NODE]
cs lisp stats TARGET [--can NODE]
cs lisp repl TARGET "(+ 10 32)" [--can NODE]
cs lisp pack script.lisp bundled.lbm
cs qml read TARGET <hardware|application> ui.qml [--can NODE]
cs pkg info package.vescpkg
cs pkg build pkgdesc.qml output.vescpkg
```

## Calculators, DBC, Logs & Simulation

```sh
cs battery-cutoff 12                             # 12S Li-ion preset cutoffs (JSON)
cs battery-cutoff 18 3.4 3.1                     # Custom per-cell start/end cutoffs
cs drivetrain 14 120 21000 15 45                 # 14P, 120mm wheel, 21k eRPM, 15:45T
cs drivetrain 14 120 21000 --ratio 3.0           # Direct ratio syntax
cs dbc pack.dbc 0x100 50140000 [--extended]      # Decode CAN frame with DBC
cs log ride.csv                                  # Summarize realtime/controller CSV log
cs sim [65102]                                   # Start TCP virtual controller (CAN 0+7)
cs sim-udp [65102]                               # Start UDP virtual controller
```
