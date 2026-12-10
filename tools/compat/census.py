#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Generate the source-level surface index from the pinned upstream tree."""

import argparse
import re
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path


PIN = "6ef2e7a325dc322f9c39d25938be318b775e2861"


def rows(source):
    paths = (source / "datatypes.h").read_text()
    for match in re.finditer(r"\b((?:COMM_|CAN_PACKET_)\w+)\s*=\s*(\d+)", paths):
        name, value = match.groups()
        yield "command" if name.startswith("COMM_") else "can-id", name, value, "datatypes.h"

    main_cpp = (source / "main.cpp").read_text()
    for name in sorted(set(re.findall(r'str == "(--[\w]+)"', main_cpp))):
        yield "cli", name, "", "main.cpp"
    for module, name in re.findall(r'qmlRegisterType<[^>]+>\("([^"]+)"[^,]*,\s*\d+,\s*\d+,\s*"([^"]+)"', main_cpp):
        yield "qml-type", f"{module}.{name}", "", "main.cpp"

    for category, pattern in [("desktop-page", "pages/page*.cpp"), ("mobile-qml", "mobile/*.qml")]:
        for path in sorted(source.glob(pattern)):
            yield category, path.stem, "", path.relative_to(source).as_posix()

    resource = source / "res/config/res_config.qrc"
    for entry in ET.parse(resource).iterfind(".//file"):
        path = (resource.parent / entry.text).relative_to(source)
        xml = ET.parse(source / path).getroot()
        details = f"{len(xml.findall('./Params/*'))} params, {len(xml.findall('./SerOrder/ser'))} wire entries"
        yield "schema", entry.text, details, path.as_posix()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    args = parser.parse_args()
    revision = subprocess.check_output(["git", "-C", args.source, "rev-parse", "HEAD"], text=True).strip()
    if revision != PIN:
        parser.error(f"expected upstream {PIN}, got {revision}")
    print("kind\tname\tdetail\tupstream_path")
    for row in rows(args.source):
        print("\t".join(row))


if __name__ == "__main__":
    main()
