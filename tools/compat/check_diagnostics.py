#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Read diagnostics and stored code against replies encoded by pinned firmware."""

import argparse
import binascii
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile

from check import FIRMWARE_PIN, ROOT, export_sources


def packet(payload):
    checksum = binascii.crc_hqx(payload, 0)
    return bytes([2, len(payload)]) + payload + checksum.to_bytes(2, "big") + bytes([3])


def exchange(cli, kind, expected_request, reply):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        listener.settimeout(4)
        address = f"127.0.0.1:{listener.getsockname()[1]}"
        with ThreadPoolExecutor(max_workers=1) as pool:
            result = pool.submit(
                subprocess.run, [cli, "diagnostics", address, kind, "--can", "7"],
                capture_output=True, text=True, timeout=5,
            )
            link, _ = listener.accept()
            with link, link.makefile("rb") as stream:
                link.settimeout(2)
                request = packet(bytes([34, 7]) + bytes.fromhex(expected_request))
                assert stream.read(len(request)) == request, f"request mismatch for {kind}"
                frame = packet(reply)
                link.sendall(frame[:5])
                link.sendall(frame[5:])
            process = result.result()
    assert process.returncode == 0, process.stderr
    snapshot = json.loads(process.stdout)
    assert snapshot["kind"] == kind
    return snapshot["values"]


def exchange_lisp(cli, output, replies):
    requests = ["00", "820000000000000000", "820000000500000000"]
    identity = b"\x00\x06\x00ORACLE\x00"
    return exchange_code(cli, "read-lisp", [output], identity, requests, replies)


def exchange_code(cli, command, arguments, identity, requests, replies):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        listener.settimeout(4)
        address = f"127.0.0.1:{listener.getsockname()[1]}"
        with ThreadPoolExecutor(max_workers=1) as pool:
            result = pool.submit(subprocess.run, [cli, command, address, *arguments, "--can", "7"],
                                 capture_output=True, text=True, timeout=8)
            for request, reply in zip(requests[:len(replies) + 1], [identity, *replies], strict=True):
                link, _ = listener.accept()
                with link, link.makefile("rb") as stream:
                    link.settimeout(2)
                    expected = packet(bytes([34, 7]) + bytes.fromhex(request))
                    assert stream.read(len(expected)) == expected, f"{command} request mismatch"
                    frame = packet(reply)
                    link.sendall(frame[:5])
                    link.sendall(frame[5:])
            return result.result()


def compare(upstream, work):
    firmware = work / "firmware"
    export_sources(upstream, FIRMWARE_PIN, ("util/buffer.c", "util/buffer.h"), firmware)
    oracle = work / "diagnostics_oracle"
    source = firmware
    subprocess.run([os.environ.get("CC", "cc"), "-std=c99", "-O2", "-I", source,
                    ROOT / "tools/compat/firmware_diagnostics_oracle.c", source / "buffer.c",
                    "-lm", "-o", oracle], check=True)

    target = ROOT / "target"
    subprocess.run(["cargo", "build", "--locked", "-p", "controller-cli", "--target-dir", target],
                   check=True, cwd=ROOT)
    cli = target / "debug/controller-cli"
    replies = [bytes.fromhex(line.decode()) for line in subprocess.check_output([oracle]).splitlines()]
    cases = [
        ("bms", "60", {"pack_voltage_v": 15.75, "measured_current_a": -1.5,
                       "cells": [{"voltage_v": 4.0, "balancing": False},
                                 {"voltage_v": 3.75, "balancing": True}],
                       "sensor_temperatures_c": [-1.25], "humidity_percent": 52.25,
                       "charge_ratio": None, "can_id": None, "status": None}),
        ("bms", "60", {"charge_ratio": 0.75, "health_ratio": 0.875, "can_id": 7,
                       "totals": {"amp_hours_charged": 1.5, "watt_hours_charged": 2.75,
                                  "amp_hours_discharged": 3.125, "watt_hours_discharged": 4.25},
                       "pressure_pa": 102500, "status": "charging", "unknown_tail": [170]}),
        ("imu", "41ffff", {"attitude_rad": [-0.5, None, None], "acceleration_g": [None, 0.125, 1],
                            "rotation_deg_s": [None, None, -2.75],
                            "quaternion": [None, None, None, 0.25], "controller_id": None}),
        ("imu", "41ffff", {"controller_id": 7}),
        ("stats", "8007ff", {"average_speed_m_s": None, "peak_speed_m_s": 12.25,
                             "peak_power_w": 480.5, "elapsed_s": 15.125}),
        ("gnss", "9603ff", {"latitude_deg": -37.5, "longitude_deg": 122.25,
                            "altitude_m": -2.25, "speed_m_s": 12.5, "horizontal_dilution": 0.625,
                            "milliseconds_today": 60001001, "year": 2026, "month": 10,
                            "day": 17, "age_s": 0.25}),
        ("ppm", "1f", {"level": -0.125, "pulse_ms": 1.475}),
        ("adc", "20", {"level_1": 0.125, "voltage_1_v": 1.375, "level_2": 0.5, "voltage_2_v": 2.25}),
        ("nunchuk", "21", {"level": -0.5625}),
    ]
    for (kind, request, checks), reply in zip(cases, replies[:-7], strict=True):
        values = exchange(cli, kind, request, reply)
        actual = {field: values[field] for field in checks}
        assert actual == checks, (kind, actual, checks)
    print(f"{len(cases)} diagnostics replies matched the pinned firmware buffer format")
    output = work / "short-program.lbm"
    result = exchange_lisp(cli, output, replies[-7:-5])
    assert result.returncode == 0, result.stderr
    assert output.read_bytes() == b"\x00\xff\x02\x03\x80"
    output = work / "empty-program.lbm"
    result = exchange_lisp(cli, output, replies[-5:-4])
    assert result.returncode != 0 and "no stored LispBM" in result.stderr
    assert not output.exists()
    print("LispBM probe, short binary program and empty slot matched the pinned firmware buffer format")
    identity = b"\x00\x06\x00ORACLE\x00abcdefghijkl\x00\x00\x00\x00\x00\x01\x02"
    for index, slot in enumerate(("hardware", "application")):
        command = f"{117 + index:02x}"
        output = work / f"{slot}.qml"
        requests = ["00", command + "0000000000000000", command + "0000002300000000"]
        result = exchange_code(cli, "read-qml", [slot, output], identity, requests,
                               replies[len(cases) + 3 + index * 2:len(cases) + 5 + index * 2])
        assert result.returncode == 0, result.stderr
        assert output.read_bytes() == b"import QtQuick\nItem {}\n"
    print("Both QML slots matched the pinned firmware buffer format")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="controller-diagnostics-oracle-") as work:
        compare(args.upstream.resolve(), Path(work))


if __name__ == "__main__":
    main()
