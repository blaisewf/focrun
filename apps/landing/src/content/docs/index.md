---
title: Introduction
description: Local-first Rust workbench and CLI for configuring, calibrating, and diagnosing VESC-compatible motor controllers across Web, Desktop, Mobile, and terminal.
section: Getting Started
order: 1
---

Controller Studio is an open-source, from-scratch Rust rewrite of VESC Tool designed around one shared protocol core (`controller-core`, compiled with `#![forbid(unsafe_code)]`). Whether you open the browser PWA, install the 8.9 MB native desktop app, run it trackside on Android/iOS, or automate fleets with `cs`, every target executes the exact same framing, schema codecs, and safety checks.

## Core principles

- **Zero drift across platforms**: CRC16 packet framing, 76 bundled firmware schemas (`3.55` through `8.00`), FOC detection, Black Magic SWD, FFT/FIR signal processing, and DBC decoding live in `controller-core`.
- **Mandatory 4-stage write safety**: Configuration writes always re-read the controller baseline, save an automatic local backup, overlay-encode only edited fields while preserving untouched bytes verbatim, and read back byte-for-byte after the controller ACK.
- **Local-first and offline**: No accounts, no telemetry, and no cloud APIs. Even the web app caches its 981 KB WebAssembly core and all 76 schemas locally for garage and trackside use.

## Choose your path

| Workflow | Best surface | Where to start |
| --- | --- | --- |
| Instant browser setup over USB or BLE | **Web App (PWA)** | [Installation & Platforms](/docs/installation/) |
| Full native USB, SocketCAN, TCP/UDP & Hub | **Desktop App (Tauri 2)** | [Connecting Hardware](/docs/connections/) |
| Guided motor tuning & board configuration | **Workbench App** | [Motor Setup, FOC & Inputs](/docs/app/foc-and-setup/) |
| Scriptable bench ops, fleet backups & CI | **`cs` / `controller-studio` CLI** | [CLI Quick Start](/docs/cli/overview/) |

## Try it without hardware

You can test both the Workbench and the CLI immediately against the built-in dual-ESC virtual controller (`SIM-LOCAL` at local ID 0 plus `SIM-CAN` at CAN node 7):

```sh
cargo install --locked --path crates/controller-cli
cs sim
```

Then in a second terminal:

```sh
cs fw 127.0.0.1:65102 --json
cs scan 127.0.0.1:65102
cs telemetry 127.0.0.1:65102 --can 7
```
