---
title: Motor Setup, FOC & Inputs
description: Run guided single or All-CAN Auto FOC detection, verify motor spin direction, calibrate PPM/ADC/Nunchuk inputs, and level the IMU.
section: Focrun Workbench App
order: 5
---

The **Setup** workspace walks through motor detection, battery/drivetrain calculations, and input calibration behind explicit physical spin-safety gates.

## Guided All-CAN Auto FOC detection

> **Safety Warning**: Elevate driven wheels or remove chains/belts before running any motor detection or direction check. Keep the persistent top-bar **E-Stop** button within reach.

1. Open **Setup → Motor Detection** and confirm the wheel-clear safety gate.
2. Choose **Single Motor** or **All-CAN Auto FOC** for dual-drive / 4WD boards.
3. Select the motor power preset (or enter custom max power loss, open-loop ERPM, and sensorless ERPM).
4. Run detection to measure phase resistance `R`, inductance `L`, flux linkage `λ`, and Hall/encoder tables across every detected ESC on the CAN bus.

### Spin direction check

After detection completes, verify each wheel's rotation directly from the direction card:

- Pulse each motor briefly at **5% duty** to observe spin direction.
- Toggle **`m_invert_direction`** in one click for any reversed wheel (typical on dual-drive hubs or mirrored belt mounts).
- Commit with the standard 4-stage readback-verified write.

## Battery cutoff & drivetrain calculators

- **Battery calculator**: Enter series cell count (`10S`, `12S`, `18S`, `20S`, etc.) and Li-ion/LiFePO4 presets or custom per-cell thresholds to stage `l_battery_cut_start` and `l_battery_cut_end` at firmware wire precision.
- **Drivetrain calculator**: Enter motor poles, wheel diameter (mm), and pulley teeth or gear ratio to calibrate speed and distance telemetry.

## Input mapping, IMU & BMS

- **PPM / ADC / Nunchuk**: Live min/center/max sweep bars capture remote endpoints with deadband preview before staging into `APPCONF`.
- **IMU Calibration**: Visual attitude horizon (`roll`, `pitch`, `yaw`) plus 9-value accel/gyro offset calibration via `COMM_GET_IMU_CALIBRATION`.
- **BMS Management**: Inspect per-cell voltages, pack delta (mV), charge/balance toggles, and counter resets on VESC-compatible BMS nodes over CAN.
