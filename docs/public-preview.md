Controller Studio is a local-first workbench for VESC-compatible motor controllers. The desktop app, browser app, and CLI share the same Rust engine.

## Try the preview

- Start with the parked virtual controller on the Dashboard. Move the throttle or start the automatic demo to see speed, current, and power update.
- Open Configuration to search firmware-specific parameters, compare values, and restore Studio or VESC Tool backups into a draft.
- Run New Device Setup to try the motor setup flow in simulation. Use Logs to open an existing CSV or review a local recording.
- Use `controller-cli --help` for serial, network, diagnostic, backup and file workflows.

## Downloads

Use the installer for your operating system and CPU. macOS downloads are labeled `macos-arm64` for Apple silicon and `macos-x64` for Intel. CLI downloads are separate ZIP files. The web ZIP can be served over HTTPS as a static site, or on localhost for evaluation. After the first complete load, the website can open the cached app and schemas offline.

`SHA256SUMS.txt` contains the hashes for the installers, CLI and web downloads, and the matching source archive. The source archive includes build instructions, lockfiles, license material, and the upstream compatibility inventory.

## Preview coverage

Desktop packages are unsigned preview builds. Device communication remains read-only in this release. Automatic motor detection, writes, and firmware updates are exercised in the simulator. Physical-device qualification, mobile store distribution, firmware catalogs, and several scripting and package workflows are still in development.

[Build and usage guide](https://github.com/blaisewf/controller-studio#readme) · [Platform status](https://github.com/blaisewf/controller-studio/blob/main/docs/platform-status.md) · [Roadmap](https://github.com/blaisewf/controller-studio/blob/main/ROADMAP.md)
