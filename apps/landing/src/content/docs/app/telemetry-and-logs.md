---
title: Telemetry, Waveforms & SD
description: Monitor 60 fps live cockpit gauges, trigger global E-Stop, inspect phase waveforms with FFT/FIR, browse SD cards, and plot offline GNSS routes.
section: Studio Workbench App
order: 7
---

## Live Cockpit & Global E-Stop

- The **persistent live hardware strip** stays visible across every workspace tab, showing connected hardware, active CAN node, pack voltage, FET temperature, battery current, and a red **E-Stop** button (`COMM_MOTOR_ESTOP` + zero current).
- Bipolar current gauges highlight discharge in monochrome white and regenerative braking in emerald green, while FET and motor thermal arcs transition to amber (`≥ 70 °C`) and red (`≥ 85 °C`).

## Sampled Data, FFT & FIR Filtering

Open **Diagnostics → Sampled Data** to capture high-rate motor phase currents and voltages via `COMM_SAMPLE_PRINT`:

- Trigger modes: `Now`, `Start`, `Start Now`, or `Send Last Samples`.
- Built-in pure-Rust **Hann-windowed radix-2 FFT** reveals switching harmonics and mechanical resonance frequencies.
- Toggle the **15-tap Hamming FIR low-pass filter** to isolate fundamental phase waveforms without losing raw sample data.

## CAN Bus Analyzer & DBC Decoder

- Monitor live CAN frames (`COMM_CAN_FWD_FRAME`), decode standard VESC `STATUS_1`–`STATUS_6` frames automatically, or load custom `.dbc` databases for third-party BMS/display/sensor signals.
- Transmit raw standard or extended CAN frames and export captured traces directly to CSV.

## Offline GNSS Route Maps & Ride Logs

Load VESC Tool realtime CSV logs or controller SD CSV logs in **Logs**:

- Scrub synchronized time-series graphs for speed, battery/motor current, duty cycle, voltage, and temperatures.
- When GPS coordinates are present, Studio plots color-coded speed/power tracks on a **100% offline Web-Mercator SVG map** with zero external map tile requests.

## SD Card File Manager

Browse, download, upload, create directories, and delete files on VESC Express or SD-equipped controllers (`COMM_FILE_*`). Files are streamed in verified chunks with size and offset integrity checks.
