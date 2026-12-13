---
title: Configuration & Safe Writes
description: Edit motor, application, and custom controller schemas with instant search, inline diffs, automatic backups, and byte-verified readback.
section: Studio Workbench App
order: 4
---

Controller Studio bundles **76 official firmware schemas** covering VESC firmware `3.55` through `8.00` (motor, application, and info schemas), plus dynamic on-device **custom configuration schemas** for BMS, VESC Express, and balance packages.

## Editing parameters

1. Connect to your controller (or select a CAN node) and open **Configuration**.
2. Studio automatically selects the exact schema matching the controller's firmware version and CRC32C wire signature.
3. Use the live search bar (`⌘K` / `Ctrl K`) to filter by human label, parameter ID (for example `l_current_max` or `l_battery_cut_start`), or description.
4. Edited parameters show an inline amber indicator (`Was 45 A`) and a 1-click revert button so you always see what differs from the live controller.

## The 4-stage hardware write safety protocol

Every write to `MCCONF`, `APPCONF`, or custom config slots executes a strict 4-stage sequence:

1. **Re-read baseline**: Studio fetches the live configuration again immediately before writing and aborts if the controller changed since your snapshot was loaded.
2. **Automatic local backup**: The exact pre-write snapshot is persisted locally on your device so you can restore the previous known-good configuration in one click.
3. **Overlay encode + ACK**: Only modified parameters are re-serialized at the firmware's exact fixed-point wire precision. Every untouched byte from the controller's original payload is preserved verbatim, and Studio waits for the firmware's command acknowledgement.
4. **Byte-verified readback**: Studio reads the controller back and compares every byte against the candidate payload. If real STM32 firmware clamps an edited value to a hardware limit, Studio reports the exact clamped parameter key and actual value instead of failing silently.

> **Important**: Never disable verification on real hardware. If a readback mismatch reports an untouched field changing, inspect the controller for concurrent writes (for example from a LispBM script or secondary CAN host).

## Vehicle profiles & legacy VESC Tool backups

- **Profiles**: Save named motor/app limit profiles (e.g., *Street 30A*, *Track 65A*) locally and apply them with full diff preview.
- **Recovering VESC Tool `.conf` backups**: Open **Configuration → Draft tools → Backups → Open VESC Tool settings** (or use `cs config backups` in the CLI) to list and extract LZO-compressed XML backups from legacy `~/.config/VESC/VESC Tool.conf` files.
