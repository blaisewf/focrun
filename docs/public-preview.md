Controller Studio is a local-first workbench for VESC-compatible motor controllers. The desktop app, browser app, and CLI share the same Rust engine.

## Getting started

- Click **Connect** in the sidebar to connect to a VESC controller over USB/Serial (with port auto-detection on desktop), Web Serial, Bluetooth LE, TCP, or UDP.
- Open **Configuration** to search all 76 firmware schemas and custom device configs, compare values, restore Studio or VESC Tool backups, and write settings with baseline verification, automatic backup, and byte-for-byte readback.
- Use **New Device Setup** for guided FOC R/L & flux detection, optional Hall/Encoder detection, and verified write review. Use **Setup & tools** for battery/drivetrain calculators, motor comparison curves, and NRF remote pairing.
- Monitor live speed, power, temperatures, BMS cells, IMU horizon, sampled phase FFTs, CAN/DBC traffic, VESC Terminal, SD files, LispBM scripts/REPL, and `.vescpkg`/QML packages from one cohesive workspace.
- Use `controller-cli --help` for headless serial, network, terminal, LispBM, DBC, diagnostic, backup, and SD file workflows.

## Downloads

Use the installer for your operating system and CPU. macOS downloads are labeled `macos-arm64` for Apple silicon and `macos-x64` for Intel. CLI downloads are separate ZIP files. The web ZIP can be served over HTTPS as a static site, or on localhost for evaluation. After the first complete load, the website can open the cached app and schemas offline.

`SHA256SUMS.txt` contains the hashes for the installers, CLI and web downloads, and the matching source archive. The source archive includes build instructions, lockfiles, license material, and the upstream compatibility inventory.

## Release notes & safety

Desktop packages are currently unsigned builds. All real-hardware protocol codecs and write/flash/detection workflows are wired across USB/Serial, Bluetooth LE, TCP, UDP, and CAN forwarding with explicit safety checks (spin-safety confirmations, armed motor controls with always-accessible E-Stop, pre-flash confirmation dialogs, and automatic configuration backup + byte-for-byte readback). Always verify motor clearances, keep an accessible emergency disconnect, and back up your controller before flashing firmware.

[Build and usage guide](https://github.com/blaisewf/controller-studio#readme) · [Platform status](https://github.com/blaisewf/controller-studio/blob/main/docs/platform-status.md) · [Roadmap](https://github.com/blaisewf/controller-studio/blob/main/ROADMAP.md)
