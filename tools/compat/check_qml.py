#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Run the pinned package descriptors against the isolated Qt compatibility host."""

import argparse
import json
from pathlib import Path
import subprocess
import tempfile

PACKAGES_PIN = "aa9e737dcd568ee9c61acd92f8c1aea28eb4f6e2"
ROOT = Path(__file__).resolve().parents[2]


def evaluate(path, identity):
    data = subprocess.check_output(
        [ROOT / "tools/qml-host/evaluate", path, json.dumps(identity)],
        text=True,
    )
    return json.loads(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packages", type=Path)
    args = parser.parse_args()
    packages = args.packages.resolve()

    paths = subprocess.check_output(
        ["git", "-C", packages, "ls-tree", "-r", "--name-only", PACKAGES_PIN], text=True,
    ).splitlines()
    descriptors = [path for path in paths if path.endswith("/pkgdesc.qml")]
    passed = 0
    with tempfile.TemporaryDirectory(prefix="qml-corpus-") as work:
        source = Path(work) / "pkgdesc.qml"
        for path in descriptors:
            source.write_bytes(subprocess.check_output(
                ["git", "-C", packages, "show", f"{PACKAGES_PIN}:{path}"]
            ))
            metadata = evaluate(source, {"hw": "60", "hwType": 0, "major": 7, "minor": 0})
            assert metadata.get("pkgName"), path
            assert metadata.get("pkgOutput"), path
            if path == "refloat/pkgdesc.qml":
                assert metadata["compatible"] is True
                assert evaluate(source, {"hw": "vbms32", "hwType": 1})["compatible"] is False
            passed += 1
    print(f"{passed} pinned QML package descriptors loaded and ran in the isolated host")


if __name__ == "__main__":
    main()
