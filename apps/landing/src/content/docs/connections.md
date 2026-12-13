---
title: Connecting Hardware
description: Connect to VESC controllers over USB Serial, Bluetooth LE, TCP/UDP, LAN discovery, Linux SocketCAN, and VESC TCP Hub.
section: Getting Started
order: 3
---

Focrun supports every transport used by VESC hardware, with consistent CAN forwarding (`--can NODE`) across transports.

## Transport support matrix

| Transport | Desktop App | Web App (PWA) | Mobile App | `focrun` CLI |
| --- | --- | --- | --- | --- |
| USB / UART Serial | Native (`/dev/ttyACM*`, `COM*`) | Web Serial (Chromium) | — | Native (`/dev/ttyACM*`, `COM*`) |
| Bluetooth LE (VESC UART) | — | Web Bluetooth (Chrome / Bluefy) | BLE / WebView | — |
| TCP / UDP & LAN Discovery | Native | Via WebSocket Bridge | Native | Native (`tcp://`, `udp://`, `focrun discover`) |
| VESC TCP Hub (`VESCTOOL:id:pass`) | Native | Via WebSocket Bridge | Native | Native (`hub://HOST:PORT/ID`) |
| Linux SocketCAN | Native | — | — | Native (`focrun can-version`) |
| CAN Forwarding (`COMM_FORWARD_CAN`) | All links | All links | All links | All links (`--can NODE`) |

## USB Serial setup

### Linux permissions

Most Linux distributions restrict `/dev/ttyACM*` and `/dev/ttyUSB*` to the `dialout` (Debian/Ubuntu) or `uucp` (Arch) group. Add your user once and re-login:

```sh
sudo usermod -aG dialout "$USER"
```

List detected ports from the CLI:

```sh
focrun ports
focrun fw /dev/ttyACM0 --json
```

### Windows & macOS

- **Windows**: VESC USB CDC devices enumerate as `COM3`, `COM4`, etc. Run `focrun ports` to see exact port names and USB labels.
- **macOS**: Devices appear under `/dev/cu.usbmodem*`.

## CAN bus forwarding (Dual / 4WD / BMS)

Connect to any single controller on the CAN bus over USB, BLE, TCP, or Hub, then scan for peers:

- **In the Workbench**: Click **Scan CAN** in the Connections workspace and pick the active target node from the persistent top hardware strip.
- **In the CLI**: Run `focrun scan TARGET` to discover node IDs, then pass `--can NODE` to any command:

```sh
focrun scan /dev/ttyACM0
focrun fw /dev/ttyACM0 --can 7 --json
focrun telemetry /dev/ttyACM0 --can 7
```

## VESC Express Wi-Fi, LAN Discovery & TCP Hub

For VESC Express or ESP32 Wi-Fi bridges on your local network:

```sh
focrun discover
focrun fw tcp://192.168.4.1:65102 --json
```

For remote controllers connected through a VESC TCP Hub relay:

```sh
focrun fw hub://veschub.example.com:65101/my-board --password my-secret --json
```

> **Tip**: Keep passwords out of shell history by quoting or reading from an environment variable (`--password "$VESC_HUB_PASS"`).
