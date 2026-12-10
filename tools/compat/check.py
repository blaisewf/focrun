#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Build original and Rust framing implementations, compare traces and optionally time both."""

import argparse
import binascii
import json
import os
import platform
import random
import shlex
import statistics
import subprocess
import tempfile
from pathlib import Path

from census import PIN


ROOT = Path(__file__).resolve().parents[2]
FIRMWARE_PIN = "4f42b961f5394781e1c2f188c684c4102e1a27b9"


def run(command, **kwargs):
    return subprocess.check_output(command, cwd=ROOT, text=True, **kwargs).strip()


def export_sources(checkout, revision, files, dest):
    # Use a pristine export so a locally modified checkout cannot change the oracle.
    dest.mkdir()
    for file in files:
        raw = subprocess.check_output(["git", "-C", checkout, "show", f"{revision}:{file}"])
        (dest / Path(file).name).write_bytes(raw)


def build(upstream, tmp):
    source = tmp / "upstream"
    export_sources(upstream, PIN, ("packet.cpp", "packet.h"), source)
    moc_dir = run(["qmake6", "-query", "QT_HOST_LIBEXECS"])
    moc = tmp / "moc_packet.cpp"
    subprocess.run([str(Path(moc_dir) / "moc"), str(source / "packet.h"), "-o", str(moc)], check=True)
    qt = tmp / "qt_packet_oracle"
    flags = shlex.split(run(["pkg-config", "--cflags", "--libs", "Qt6Core"]))
    compiler = os.environ.get("CXX", "c++")
    subprocess.run([compiler, "-std=c++17", "-O3", "-DNDEBUG", "-fPIC", "-I", str(source),
                    str(ROOT / "tools/compat/qt_packet_oracle.cpp"), str(source / "packet.cpp"),
                    str(moc), "-o", str(qt), *flags], check=True)

    subprocess.run(["cargo", "build", "--locked", "--release", "-p", "controller-core", "--example",
                    "packet_oracle", "--target-dir", str(tmp / "target")], check=True, cwd=ROOT)
    return qt, tmp / "target/release/examples/packet_oracle"


def build_firmware(upstream, tmp):
    source = tmp / "firmware"
    export_sources(upstream, FIRMWARE_PIN, ("comm/packet.c", "comm/packet.h", "util/crc.c", "util/crc.h"), source)
    objects = []
    for name in ("packet", "crc"):
        obj = source / f"{name}.o"
        subprocess.run([os.environ.get("CC", "cc"), "-std=c11", "-O3", "-DNO_STM32", "-c",
                        str(source / f"{name}.c"), "-o", str(obj)], check=True)
        objects.append(str(obj))
    binary = tmp / "firmware_packet_oracle"
    subprocess.run([os.environ.get("CXX", "c++"), "-std=c++17", "-O3", "-I", str(source),
                    str(ROOT / "tools/compat/firmware_packet_oracle.cpp"), *objects, "-o", str(binary)], check=True)
    return binary


def wire(payload, length_bytes):
    length = len(payload).to_bytes(length_bytes, "big")
    crc = binascii.crc_hqx(payload, 0).to_bytes(2, "big")
    return bytes([length_bytes + 1]) + length + payload + crc + b"\x03"


def workload():
    seed = random.Random(20261210)
    sizes = [1, 2, 19, 20, 64, 254, 255, 256, 257, 512, 980, 4096, 9999, 10000]
    payloads = [seed.randbytes(size) for size in sizes]
    frames = [wire(data, 1 + (len(data) > 255)) for data in payloads]
    cases = ["E " + (data.hex() or "_") for data in [b"", *payloads, bytes(10001), bytes(65536)]]

    def decode(parts):
        cases.append("D " + " ".join(part.hex() or "_" for part in parts))

    def split(data, chunk):
        return [data[i:i + chunk] for i in range(0, len(data), chunk)]

    for frame in frames:
        for chunk in (1, 2, 3, 5, 20, 64, 4096, 32768):
            decode(split(frame, chunk))
    alternate_255 = wire(payloads[6], 2)
    bad = [b"\xff\xfe", b"\x02\0", b"\x03\x40\0", b"\x04\x01\0\0",
           frames[7][:-1] + b"\xff", frames[7][:-2] + bytes([frames[7][-2] ^ 0xff, 3]),
           wire(payloads[5], 2), wire(payloads[6], 3), frames[-1][:-1]]
    for index in range(256):
        mixed = [seed.choice([*frames, alternate_255, *bad]) for _ in range(seed.randint(2, 7))]
        if index % 4 == 0:
            mixed.insert(1, seed.randbytes(seed.randint(1, 30)))
        data = b"".join(mixed) + frames[0]
        decode(split(data, seed.choice([13, 64, 128, 4096, 11000])))
    decode([b"", alternate_255, b"", frames[7]])
    decode([wire(bytes(10_001), 2) + frames[0]])
    return cases


def firmware_workload():
    # Constrain the same wire to payloads supported by both implementations.
    seed = random.Random(20261211)
    cases = []
    for size in (1, 19, 20, 64, 254, 255, 256, 511, 512):
        payload = seed.randbytes(size)
        cases.append("E " + payload.hex())
        data = wire(payload, 2 if size > 255 else 1)
        for chunk in (1, 20, 512):
            cases.append("D " + " ".join(data[i:i + chunk].hex() for i in range(0, len(data), chunk)))
    return cases


def compare(upstream, rust, cases, name):
    trace = "\n".join(cases) + "\n"
    # Retain empty lines for rejected encoder inputs.
    results = [subprocess.check_output([binary], input=trace, text=True).splitlines() for binary in (upstream, rust)]
    if any(len(result) != len(cases) for result in results):
        raise SystemExit("oracle produced an unexpected number of lines")
    for index, (expected, observed) in enumerate(zip(*results)):
        if expected != observed:
            directory = ROOT / "target"
            directory.mkdir(exist_ok=True)
            (directory / "packet-mismatch.txt").write_text(cases[index] + "\n")
            raise SystemExit(f"mismatch at case {index + 1}. Input saved in target/packet-mismatch.txt")
    print(f"{len(cases)} differential cases passed against {name}")


def benchmark(qt, rust, repeats):
    results = []
    for mode, size, chunk, count in [("encode", 64, 0, 900_000), ("encode", 512, 0, 300_000),
                                     ("decode", 64, 20, 900_000), ("decode", 512, 20, 300_000),
                                     ("decode", 512, 1024, 300_000), ("decode", 4096, 1024, 60_000)]:
        timings = {"qt": [], "rust": []}
        arg = ["bench", mode, str(size), str(chunk), str(count)]
        for repeat in range(repeats):
            ordering = [("qt", qt), ("rust", rust)]
            if repeat % 2:
                ordering.reverse()
            validation = []
            for name, binary in ordering:
                elapsed, seen, checksum = map(int, run([binary, *arg]).split())
                validation.append((seen, checksum))
                timings[name].append(elapsed / count)
            if validation[0] != validation[1] or validation[0][0] != count:
                raise SystemExit(f"workload correctness check failed for {arg}")
        results.append({"operation": mode, "payload_bytes": size, "chunk_bytes": chunk,
                        "frames_per_run": count, "ns_per_frame": timings,
                        "median_ns_per_frame": {name: statistics.median(values) for name, values in timings.items()}})
    return {"upstream": PIN, "platform": platform.platform(), "qt": run(["pkg-config", "--modversion", "Qt6Core"]),
            "compiler": run([os.environ.get("CXX", "c++"), "--version"]).splitlines()[0],
            "rustc": run(["rustc", "--version"]), "repeats": repeats, "workloads": results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    parser.add_argument("--firmware", type=Path, help="also compare against the pinned controller firmware")
    parser.add_argument("--benchmark-json", type=Path)
    parser.add_argument("--repeats", type=int, default=5)
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error("--repeats must be at least one")
    with tempfile.TemporaryDirectory(prefix="controller-oracle-") as temp:
        qt, rust = build(args.upstream.resolve(), Path(temp))
        compare(qt, rust, workload(), "Qt Packet")
        if args.firmware:
            firmware = build_firmware(args.firmware.resolve(), Path(temp))
            compare(firmware, rust, firmware_workload(), "firmware packet.c")
        if args.benchmark_json:
            args.benchmark_json.parent.mkdir(parents=True, exist_ok=True)
            args.benchmark_json.write_text(json.dumps(benchmark(qt, rust, args.repeats), indent=2) + "\n")


if __name__ == "__main__":
    main()
