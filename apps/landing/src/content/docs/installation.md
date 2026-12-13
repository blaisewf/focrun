---
title: Installation & Platforms
description: Run Controller Studio in your browser, install native desktop or mobile builds, or install the cs / controller-studio CLI.
section: Getting Started
order: 2
---

Controller Studio ships for five runtime targets built from the same Rust protocol engine.

## Web App (PWA)

Open [controller-studio-one.vercel.app](https://controller-studio-one.vercel.app) in any modern browser. After the first load, the service worker caches the WebAssembly runtime and all 76 firmware schemas so the studio continues working completely offline.

- **Desktop Chrome / Edge / Brave**: Supports **Web Serial** (direct USB cable), **Web Bluetooth LE**, and **WebSocket Bridge**.
- **Android Chrome**: Supports **Web Bluetooth LE** and **WebSocket Bridge**. Tap **Add to Home Screen** to install as a standalone app.
- **iPhone & iPad**: Safari supports **Add to Home Screen** + **WebSocket Bridge**; for direct Bluetooth LE on iOS, open the web app in **Bluefy**.

## Desktop (Linux, macOS, Windows)

Download the release package for your platform from [GitHub Releases](https://github.com/blaisewf/controller-studio/releases):

- **Linux**: `.deb` or `.AppImage` (8.9 MB thin-LTO binary with direct serial, SocketCAN, TCP/UDP, LAN discovery, and VESC TCP Hub).
- **macOS**: Universal/Apple Silicon (`aarch64`) and Intel (`x86_64`) `.dmg` installers.
- **Windows**: `x64` NSIS installer with automatic USB COM port enumeration.

### Building desktop from source

```sh
npm --prefix apps/workbench ci
npm --prefix apps/workbench run tauri -- build -- --locked
```

## Mobile (Android & iOS)

Native mobile wrappers bundle the static workbench and serialized WASM runtime inside Tauri 2:

- **Android**: Native APK verified on Android 16 with TCP/UDP/Hub networking and WebView WASM execution.
- **iPhone & iPad**: Native Tauri 2 iOS project (requires macOS + Xcode for `.ipa` signing) or installable Safari / Bluefy PWA.

See `docs/mobile-and-web.md` in the repository for Android NDK and Xcode signing setup.

## Command Line (`cs` / `controller-studio`)

Install the CLI binaries directly from the workspace with Cargo (Rust 1.85+):

```sh
cargo install --locked --path crates/controller-cli
```

This installs three identical entrypoints on your `PATH`:

- `cs` — concise daily-driver prefix (`cs help`, `cs fw`, `cs config write`, `cs sd ls`)
- `controller-studio` — full readable prefix (`controller-studio help`)
- `controller-cli` — backwards-compatible alias for legacy scripts and CI oracles

Verify your installation:

```sh
cs version
cs help
```
