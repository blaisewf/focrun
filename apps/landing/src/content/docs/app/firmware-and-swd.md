---
title: Firmware, Bootloaders & SWD
description: Safely flash application firmware and bootloaders with hardware-match protection, All-CAN broadcast updates, and Black Magic SWD recovery.
section: Studio Workbench App
order: 6
---

Flashing the wrong hardware target is the fastest way to brick a motor controller. Controller Studio guards every firmware upload with automatic hardware matching, pre-flash configuration backups, and built-in SWD recovery.

## Hardware-match preflight guard

When you select a `.bin`, `.hex` (Intel HEX), or `.staged.bin` firmware image, Studio compares the image filename against the connected controller's reported `hardware_name` (for example `60_mk5`, `75_300_r3`, `little_focer`, `stormcore`, `vesc_express`):

- **Exact match**: Filename matches the connected board revision.
- **Family match**: Filename matches the board family; confirm exact PCB revision before flashing.
- **Mismatch**: Flashing is blocked behind a hard warning so you cannot accidentally flash a `75_300` binary onto a `60_mk5` controller.

You can also run the exact same check from the CLI:

```sh
cs fw match VESC_60_mk5_6.06.bin 60_mk5
```

## Single & All-CAN updates

1. Studio automatically backs up the active controller's `MCCONF`, `APPCONF`, and custom configuration before starting an update.
2. Choose **Application**, **Bootloader**, or **All-CAN Broadcast** to update every matching controller on the CAN bus.
3. Images are staged with CRC16/length headers (and optional heatshrink/LZO chunking where supported), erased cleanly, transferred in verified chunks, and booted only after verification passes.

## Black Magic SWD programmer & unbricking

Any working VESC controller can act as an SWD hardware debugger (`COMM_BM_*`) to recover a bricked STM32 or nRF5x target:

1. Wire `SWDIO`, `SWCLK`, and `GND` from your programmer VESC's SWD header to the target board (power target safely via current-limited supply).
2. Open **Firmware → SWD Programmer** (or run `cs swd connect` in the CLI).
3. Select the pin mapping (**Default STM32** or **nRF5x**) and click **Connect**.
4. Inspect flash memory (`0x08000000`), erase flash, write bootloader + application binaries, and reboot the recovered board.
