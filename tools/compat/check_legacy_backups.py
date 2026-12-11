#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Compare portable VESC Tool backup recovery with Qt and the pinned LZO encoder."""

import argparse
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import tempfile

from census import PIN
from check import ROOT, export_sources, run


def compare(upstream, tmp):
    source = tmp / "upstream"
    export_sources(upstream, PIN, ("lzokay/lzokay.cpp", "lzokay/lzokay.hpp"), source)
    oracle = tmp / "legacy_settings_oracle"
    flags = shlex.split(run(["pkg-config", "--cflags", "--libs", "Qt6Core"]))
    subprocess.run([os.environ.get("CXX", "c++"), "-std=c++17", "-O2", "-fPIC", "-I", source,
                    ROOT / "tools/compat/legacy_settings_oracle.cpp", source / "lzokay.cpp", "-o", oracle,
                    *flags], check=True)
    subprocess.run([oracle, tmp], check=True)
    target = ROOT / "target"
    subprocess.run(["cargo", "build", "--locked", "-p", "controller-cli", "--target-dir", target], check=True, cwd=ROOT)
    command = [target / "debug/controller-cli", "legacy-backups", tmp / "legacy.conf"]
    entries = json.loads(subprocess.check_output(command))
    assert entries == [
        {"index": 1, "uuid": "000102030405060708090A0B", "name": '@Garage, Équipement \\\t"A"', "has_custom": True},
        {"index": 2, "uuid": "", "name": "", "has_custom": False},
    ], entries
    for kind, field in (("motor", "mcconf"), ("app", "appconf"), ("custom", "customconf")):
        exported = subprocess.check_output([*command, "--extract", "1", kind])
        assert exported == (tmp / f"{field}.xml").read_bytes(), kind

    missing_custom = subprocess.run([*command, "--extract", "2", "custom"], capture_output=True)
    assert missing_custom.returncode == 1 and not missing_custom.stdout, missing_custom

    settings = (tmp / "legacy.conf").read_text()
    app = re.search(r"^2\\appconf=(.+)$", settings, re.MULTILINE).group(1)
    broken = tmp / "broken.conf"
    for invalid in ('"AAAAAA=="', app):
        broken.write_text(re.sub(r"(^2\\mcconf=).*$", lambda match: match[1] + invalid, settings, flags=re.MULTILINE))
        rejected = subprocess.run([*command[:2], broken], capture_output=True)
        assert rejected.returncode == 1 and not rejected.stdout, rejected
        assert b"invalid mcconf in VESC Tool backup 2" in rejected.stderr, rejected.stderr
    print("Legacy settings entries and motor, application and custom XML match Qt and the pinned VESC Tool LZO encoder")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="controller-legacy-oracle-") as temp:
        compare(args.upstream.resolve(), Path(temp))


if __name__ == "__main__":
    main()
