#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Build original and Rust framing implementations, compare traces and optionally time both."""

import argparse
import binascii
import hashlib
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
FIRMWARE_RELEASES = (
    ("3.55", "e09bc7ce22498cd0b139147c58b95bc12d856e55", "", ""),
    ("5.03", "92efab4896850ae18d26c56dbe39a683a5083d99", "", ""),
    ("6.00", "4b822f0f944918957c55391ca0672925153f3fde", "comm/", "util/"),
)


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


def build_firmware(upstream, tmp, revision=FIRMWARE_PIN, packet_dir="comm/", crc_dir="util/", limit=512):
    source = tmp / f"firmware-{revision[:8]}-{limit}"
    export_sources(upstream, revision,
                   (packet_dir + "packet.c", packet_dir + "packet.h", crc_dir + "crc.c", crc_dir + "crc.h"), source)
    limit_flags = [f"-DPACKET_MAX_PL_LEN={limit}"] if limit != 512 else []
    objects = []
    for name in ("packet", "crc"):
        obj = source / f"{name}.o"
        subprocess.run([os.environ.get("CC", "cc"), "-std=c11", "-O3", "-DNO_STM32", *limit_flags, "-c",
                        str(source / f"{name}.c"), "-o", str(obj)], check=True)
        objects.append(str(obj))
    binary = source / "firmware_packet_oracle"
    subprocess.run([os.environ.get("CXX", "c++"), "-std=c++17", "-O3", *limit_flags, "-I", str(source),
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


def firmware_workload(limit=512):
    # Constrain the same wire to payloads supported by both implementations.
    seed = random.Random(20261211)
    cases = []
    sizes = {1, 19, 20, 64, 254, 255, 256, limit - 1, limit}
    for size in sorted(size for size in sizes if size <= limit):
        payload = seed.randbytes(size)
        cases.append("E " + payload.hex())
        data = wire(payload, 2 if size > 255 else 1)
        for chunk in (1, 20, 512):
            cases.append("D " + " ".join(data[i:i + chunk].hex() for i in range(0, len(data), chunk)))
    return cases


def check_firmware_limit(binary, limit):
    accepted = b"\xa5" * limit
    rejected = b"\xa5" * (limit + 1)
    oversize_frame = wire(rejected, 2 if len(rejected) > 255 else 1)
    probe_frame = wire(b"\xa5", 1)
    # Separate decode lines start fresh sessions. Recovery within the same
    # stream depends on the header candidates found in an oversized frame.
    trace = f"E _\nE {accepted.hex()}\nE {rejected.hex()}\nD {oversize_frame.hex()}\nD {probe_frame.hex()}\n"
    actual = subprocess.check_output([binary], input=trace, text=True).splitlines()
    expected = ["", wire(accepted, 2 if limit > 255 else 1).hex(), "", "|", "a5,|"]
    if actual != expected:
        raise SystemExit(f"firmware did not enforce its {limit}-byte payload limit")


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


def benchmark(qt, rust, repeats, baseline=None):
    binaries = [("qt", qt), ("rust", rust)]
    if baseline:
        binaries.append(("studio_baseline", baseline))
    results = []
    for mode, size, chunk, count in [("encode", 64, 0, 900_000), ("encode", 512, 0, 300_000),
                                     ("decode", 64, 20, 900_000), ("decode", 512, 20, 300_000),
                                     ("decode", 512, 1024, 300_000), ("decode", 4096, 1024, 60_000)]:
        timings = {name: [] for name, _ in binaries}
        arg = ["bench", mode, str(size), str(chunk), str(count)]
        for repeat in range(repeats):
            start = repeat % len(binaries)
            ordering = binaries[start:] + binaries[:start]
            validation = []
            for name, binary in ordering:
                elapsed, seen, checksum = map(int, run([binary, *arg]).split())
                validation.append((seen, checksum))
                timings[name].append(elapsed / count)
            if any(observed != validation[0] for observed in validation) or validation[0][0] != count:
                raise SystemExit(f"workload correctness check failed for {arg}")
        results.append({"operation": mode, "payload_bytes": size, "chunk_bytes": chunk,
                        "frames_per_run": count, "ns_per_frame": timings,
                        "median_ns_per_frame": {name: statistics.median(values) for name, values in timings.items()}})
    return {"upstream": PIN, "platform": platform.platform(), "qt": run(["pkg-config", "--modversion", "Qt6Core"]),
            "compiler": run([os.environ.get("CXX", "c++"), "--version"]).splitlines()[0],
            "rustc": run(["rustc", "--version"]), "repeats": repeats,
            "binary_sha256": {name: hashlib.sha256(path.read_bytes()).hexdigest() for name, path in binaries},
            "workloads": results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    parser.add_argument("--firmware", type=Path, help="also compare against the pinned controller firmware")
    parser.add_argument("--firmware-releases", action="store_true", help="compare released firmware and configured payload limits")
    parser.add_argument("--benchmark-json", type=Path)
    parser.add_argument("--baseline-packet-oracle", type=Path, help="include an earlier release-built Rust packet_oracle in timings")
    parser.add_argument("--repeats", type=int, default=5)
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error("--repeats must be at least one")
    if args.firmware_releases and not args.firmware:
        parser.error("--firmware-releases requires --firmware")
    if args.baseline_packet_oracle and not args.benchmark_json:
        parser.error("--baseline-packet-oracle requires --benchmark-json")
    with tempfile.TemporaryDirectory(prefix="controller-oracle-") as temp:
        qt, rust = build(args.upstream.resolve(), Path(temp))
        compare(qt, rust, workload(), "Qt Packet")
        if args.firmware:
            checkout = args.firmware.resolve()
            firmware = build_firmware(checkout, Path(temp))
            compare(firmware, rust, firmware_workload(), "firmware packet.c")
            check_firmware_limit(firmware, 512)
            if args.firmware_releases:
                for version, revision, packet_dir, crc_dir in FIRMWARE_RELEASES:
                    firmware = build_firmware(checkout, Path(temp), revision, packet_dir, crc_dir)
                    compare(firmware, rust, firmware_workload(), f"firmware {version} packet.c")
                    check_firmware_limit(firmware, 512)
                for limit in (128, 1024):
                    firmware = build_firmware(checkout, Path(temp), limit=limit)
                    compare(firmware, rust, firmware_workload(limit), f"firmware packet.c with a {limit}-byte limit")
                    check_firmware_limit(firmware, limit)
        if args.benchmark_json:
            args.benchmark_json.parent.mkdir(parents=True, exist_ok=True)
            baseline = args.baseline_packet_oracle.resolve(strict=True) if args.baseline_packet_oracle else None
            args.benchmark_json.write_text(json.dumps(benchmark(qt, rust, args.repeats, baseline), indent=2) + "\n")


if __name__ == "__main__":
    main()
