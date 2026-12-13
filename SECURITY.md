# Security & Hardware Safety Policy

Controller Studio interacts directly with high-power motor controllers, firmware bootloaders, SWD debug probes, and vehicle battery systems. We treat both **software security vulnerabilities** and **hardware safety bugs** (such as unintended motor torque commands, corrupted configuration writes, or flash-bricking bugs) with top priority.

## Reporting a vulnerability or safety-critical bug

Please **do not** open a public GitHub issue for security vulnerabilities or exploitable safety flaws.

Instead, report them privately via **GitHub Security Advisories** (`Security → Advisories → Report a vulnerability` on this repository).

Please include:
- A clear description of the issue and its impact
- Steps to reproduce (or a minimal wire capture / configuration XML / `.vescpkg` / `.lbm` fixture)
- Affected platform(s), transport (USB, BLE, TCP/UDP, TCP Hub, WebSocket, CAN), controller hardware, and VESC firmware version

## Scope

Security & safety reports are especially welcome for:
- Configuration wire serialization/deserialization mismatches or silent corruption of untouched parameters
- Unintended activation of motor drive commands (`COMM_SET_*`), E-Stop failures, or bypass of armed-output / spin-safety checks
- Firmware staging, CRC verification, bootloader erase, or SWD flash-address errors
- Sandboxed QML UI runner or LispBM/package parsing issues (XSS, script injection, path traversal in SD card paths)
- Content Security Policy (CSP) or Tauri IPC privilege issues

## Supported versions

The `main` branch and latest release tags receive fixes.
