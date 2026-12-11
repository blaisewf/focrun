#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Read identity, diagnostics and stored code against replies encoded by pinned firmware."""

import argparse
import binascii
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import tempfile

from check import FIRMWARE_PIN, FIRMWARE_RELEASES, ROOT, export_sources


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
    return exchange_commands(cli, "read-lisp", [output], identity, requests, replies)


def exchange_commands(cli, command, arguments, identity, requests, replies, can_id=7):
    flags = [] if can_id is None else ["--can", str(can_id)]
    route = b"" if can_id is None else bytes([34, can_id])
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        listener.settimeout(4)
        address = f"127.0.0.1:{listener.getsockname()[1]}"
        with ThreadPoolExecutor(max_workers=1) as pool:
            result = pool.submit(subprocess.run, [cli, command, address, *arguments, *flags],
                                 capture_output=True, text=True, timeout=8)
            for request, reply in zip(requests[:len(replies) + 1], [identity, *replies], strict=True):
                link, _ = listener.accept()
                with link, link.makefile("rb") as stream:
                    link.settimeout(2)
                    expected = packet(route + bytes.fromhex(request))
                    assert stream.read(len(expected)) == expected, f"{command} request mismatch"
                    frame = packet(reply)
                    link.sendall(frame[:5])
                    link.sendall(frame[5:])
            return result.result()


def identity_source(upstream, work, revision, command_dir):
    source = work / f"identity-{revision[:8]}"
    export_sources(upstream, revision, (command_dir + "commands.c", "conf_general.h", "datatypes.h"), source)
    commands = (source / "commands.c").read_text()
    case = re.search(r"^\tcase COMM_FW_VERSION: \{\n.*?^\t} break;", commands, re.MULTILINE | re.DOTALL)
    if not case:
        raise ValueError(f"missing firmware identity case in {revision}")
    (source / "firmware_identity_case.inc").write_text(case.group() + "\n")
    config = (source / "conf_general.h").read_text()
    datatypes = (source / "datatypes.h").read_text()
    identifiers = re.findall(r"^\s*(COMM_FW_VERSION|HW_TYPE_VESC)\s*=\s*(\d+),", datatypes, re.MULTILINE)
    versions = re.findall(r"^#define\s+(FW_VERSION_MAJOR|FW_VERSION_MINOR|FW_TEST_VERSION_NUMBER)\s+(\d+)",
                          config, re.MULTILINE)
    constants = "".join(f"#define {name} {value}\n" for name, value in [*identifiers, *versions])
    (source / "firmware_identity_constants.h").write_text(constants)
    return source


def expected_identity(major, minor, test_build, built_in_ui, secondary):
    expected = {
        "major": major, "minor": minor, "hardware_name": "ORACLE",
        "uuid": list(range(1, 13)), "paired": secondary,
        "test_build": None, "hardware_type": None, "custom_configs": None, "phase_filters": None,
        "qml_modes": None, "nrf_flags": None, "firmware_name": None, "hardware_config_crc": None,
        "lisp_bytecode_version": None, "unrecognized_tail": [],
    }
    if major >= 5:
        if secondary:
            expected["uuid"][-1] += 1
        expected.update(test_build=test_build, hardware_type=0, custom_configs=0, phase_filters=built_in_ui,
                        qml_modes=[2, 1] if built_in_ui else [0, 2 if secondary else 0])
    if major >= 6:
        expected.update(custom_configs=2 if secondary else 0, nrf_flags=0x81 if secondary else 0,
                        firmware_name="fixture build" if built_in_ui else "")
    if major >= 8:
        expected["hardware_config_crc"] = 0x89abcdef
    return expected


def check_identities(upstream, work, cli, buffer, include_releases):
    editions = {"3.55": (3, 55, 0), "5.03": (5, 3, 0), "6.00": (6, 0, 0), "development": (8, 0, 1)}
    refs = list(FIRMWARE_RELEASES) if include_releases else []
    refs.append(("development", FIRMWARE_PIN, "comm/", "util/"))
    count = 0
    for label, revision, command_dir, _ in refs:
        major, minor, test_build = editions[label]
        source = identity_source(upstream, work, revision, command_dir)
        oracle = source / "firmware_identity_oracle"
        buffer_sources = ["-I", buffer, buffer / "buffer.c", "-lm"] if revision == FIRMWARE_PIN else []
        for built_in_ui in ((False,) if major == 3 else (False, True)):
            flags = ["-DORACLE_BUILT_IN_UI"] if built_in_ui else []
            subprocess.run([os.environ.get("CC", "cc"), "-std=c99", "-O2", "-I", source, *flags,
                            ROOT / "tools/compat/firmware_identity_oracle.c", *buffer_sources,
                            "-o", oracle], check=True)
            replies = subprocess.check_output([oracle], text=True).splitlines()
            for secondary, raw in zip((False, True), replies, strict=True):
                reply = bytes.fromhex(raw)
                result = exchange_commands(cli, "firmware-version", ["--json"], reply, ["00"], [],
                                           can_id=7 if secondary else None)
                assert result.returncode == 0, (label, result.stderr)
                expected = expected_identity(major, minor, test_build, built_in_ui, secondary)
                actual = json.loads(result.stdout)
                assert actual == expected, (label, built_in_ui, secondary, actual, expected)
                count += 1
                if revision == FIRMWARE_PIN and built_in_ui and not secondary:
                    for torn, field in ((reply[:-1], "hardware config CRC"), (reply[:-5], "firmware name")):
                        reject = exchange_commands(cli, "firmware-version", ["--json"], torn, ["00"], [], can_id=None)
                        assert reject.returncode != 0 and f"incomplete {field}" in reject.stderr, reject
                        assert not reject.stdout, reject.stdout
    labels = ", ".join(ref[0] for ref in refs)
    print(f"{count} direct and CAN-forwarded identity replies matched upstream firmware ({labels})")
    print("The CLI rejects truncated firmware names and hardware CRCs without printing partial JSON")


def compare(upstream, work, include_releases):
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
    check_identities(upstream, work, cli, firmware, include_releases)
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
        result = exchange_commands(cli, "read-qml", [slot, output], identity, requests,
                                   replies[len(cases) + 3 + index * 2:len(cases) + 5 + index * 2])
        assert result.returncode == 0, result.stderr
        assert output.read_bytes() == b"import QtQuick\nItem {}\n"
    print("Both QML slots matched the pinned firmware buffer format")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    parser.add_argument("--firmware-releases", action="store_true", help="also check identity replies from released firmware")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="controller-diagnostics-oracle-") as work:
        compare(args.upstream.resolve(), Path(work), args.firmware_releases)


if __name__ == "__main__":
    main()
