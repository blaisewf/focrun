---
title: CLI Quick Start
description: Install and use the focrun command-line interface across Serial, TCP, UDP, VESC TCP Hub, and SocketCAN.
section: Command Line (focrun)
order: 9
---

The Focrun CLI ships as **`focrun`** (plus a backwards-compatible `controller-cli` alias). Both binaries share the exact same Rust core as the desktop and web workbench.

## Install

```sh
cargo install --locked --path crates/controller-cli
```

Verify the installed prefix and inspect built-in topic help:

```sh
focrun version
focrun help
focrun help config
focrun help sd
```

## Unified `TARGET` syntax

Every live command accepts the same `TARGET` formats, plus optional `--can NODE`, `--baud RATE`, and `--password PASS` flags:

| Target format | Example | Transport |
| --- | --- | --- |
| `IP:PORT` | `127.0.0.1:65102` | Direct TCP controller or simulator |
| `tcp://HOST:PORT` | `tcp://vesc-bench.local:65102` | TCP with DNS / mDNS hostname resolution |
| `udp://HOST:PORT` | `udp://192.168.4.1:65102` | UDP controller / VESC Express |
| `/dev/...` or `COM*` | `/dev/ttyACM0`, `COM3`, `serial:///dev/cu.usbmodem1` | Native USB / UART serial (default `115200` baud) |
| `hub://HOST:PORT/ID` | `hub://veschub.example.com:65101/my-board` | VESC TCP Hub relay (`--password PASS`) |

## Output conventions & exit codes

- Structured commands emit compact, deterministic **JSON** (or **JSONL** when streaming with `telemetry --watch`) on `stdout` so you can pipe directly into `jq`.
- Configuration export commands (`focrun config read`, `focrun config custom`) emit standard VESC **XML** on `stdout`.
- File-creating commands (`focrun sd get`, `focrun lisp read`, `focrun qml read`, `focrun fw pack`) refuse to overwrite existing files to prevent accidental data loss.
- **Exit codes**:
  - `0` — Success
  - `1` — Operation or transport error (message printed to `stderr`)
  - `2` — Invalid CLI arguments or usage error
