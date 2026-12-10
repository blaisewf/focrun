#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Compare staged application files with the original C compression and wire header."""

import argparse
import binascii
import os
from pathlib import Path
import subprocess
import tempfile

from check import ROOT
from check_config import export_file


def compare(upstream, work):
    for file in ("heatshrink_encoder.c", "heatshrink_encoder.h", "heatshrink_common.h", "heatshrink_config.h"):
        export_file(upstream, f"heatshrink/{file}", work)
    oracle = work / "firmware_stage_oracle"
    source = work / "heatshrink"
    subprocess.run([os.environ.get("CC", "cc"), "-std=c99", "-O2", "-I", source,
                    ROOT / "tools/compat/firmware_stage_oracle.c", source / "heatshrink_encoder.c",
                    "-o", oracle], check=True)

    target = ROOT / "target"
    subprocess.run(["cargo", "build", "--locked", "-p", "controller-cli", "--target-dir", target],
                   check=True, cwd=ROOT)
    cli = target / "debug/controller-cli"
    examples = [
        b"123456789",
        bytes(range(251)) * 80,
        bytes(393_209),
        (bytes(range(127)) * 3300)[:400_123],
        b"\xff" * 699_999,
        b"\xff" * 700_000,
    ]
    for index, image in enumerate(examples):
        if 393_208 < len(image) < 700_000:
            payload = subprocess.check_output([oracle], input=image)
            length = (0xCC << 24) | len(payload)
        else:
            payload = image
            length = len(payload)
        expected = length.to_bytes(4, "big") + binascii.crc_hqx(payload, 0).to_bytes(2, "big") + payload
        input_file = work / f"in-{index}.bin"
        output_file = work / f"out-{index}.bin"
        input_file.write_bytes(image)
        subprocess.run([cli, "pack-firmware", input_file, output_file], check=True)
        if expected != output_file.read_bytes():
            raise SystemExit(f"staging mismatch for {len(image)} source bytes")
    print(f"{len(examples)} staged application images matched the upstream format and encoder")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="controller-stage-oracle-") as temp:
        compare(args.upstream.resolve(), Path(temp))


if __name__ == "__main__":
    main()
