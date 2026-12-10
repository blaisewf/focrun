#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Import the original, versioned schema XML as length-prefixed zlib assets."""

import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import subprocess
import xml.etree.ElementTree as ET
import zlib

from census import PIN


def import_catalog(checkout, destination):
    def source(path):
        return subprocess.check_output(["git", "-C", checkout, "show", f"{PIN}:res/config/{path}"])

    resources = ET.fromstring(source("res_config.qrc"))
    entries = []
    for node in sorted(resources.iterfind(".//file"), key=lambda node: node.text):
        path = PurePosixPath(node.text)
        xml = source(path.as_posix())
        data = len(xml).to_bytes(4, "big") + zlib.compress(xml, level=9)
        asset = path.with_suffix(".xml.qz")
        output = destination / asset
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_bytes(data)
        entries.append({"path": asset.as_posix(), "xml_bytes": len(xml), "xml_sha256": hashlib.sha256(xml).hexdigest()})

    manifest = {"upstream": "https://github.com/vedderb/vesc_tool", "revision": PIN,
                "license": "GPL-3.0-or-later", "schemas": entries}
    (destination / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    return len(entries)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    count = import_catalog(args.upstream.resolve(), args.destination)
    print(f"Imported {count} schemas from {PIN}")


if __name__ == "__main__":
    main()
