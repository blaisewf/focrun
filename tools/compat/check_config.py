#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Compare Rust configuration bytes to the original Qt ConfigParams codec."""

import argparse
import os
from pathlib import Path
import re
import shlex
import subprocess
import tempfile
import xml.etree.ElementTree as ET

from check import ROOT, run
from census import PIN


def export_file(checkout, source_path, destination):
    target = destination / source_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(subprocess.check_output(["git", "-C", checkout, "show", f"{PIN}:{source_path}"]))
    return target


def build(checkout, work):
    # ConfigParams only uses Utility for the checksum. Supply that exact function
    # without linking VescInterface and the unrelated Qt Bluetooth and GUI code.
    for name in ("configparams", "configparam", "vbytearray"):
        for ext in ("cpp", "h"):
            export_file(checkout, f"{name}.{ext}", work)
    for name in ("datatypes.h", "tcphub.h", "lzokay/lzokay.hpp", "lzokay/lzokay.cpp", "widgets/displaypercentage.h",
                 "widgets/parameditdouble.h", "widgets/parameditint.h", "widgets/parameditstring.h",
                 "widgets/parameditenum.h", "widgets/parameditbool.h", "widgets/parameditbitfield.h"):
        export_file(checkout, name, work)
    utility_code = export_file(checkout, "utility.cpp", work).read_text()
    crc = re.search(r"^uint32_t Utility::crc32c\([^\n]+\n\{.*?^\}", utility_code, re.M | re.S).group(0)
    (work / "utility.h").write_text("#pragma once\n#include <cstdint>\nstruct Utility { static uint32_t crc32c(uint8_t *, uint32_t); };\n")
    (work / "utility.cpp").write_text('#include "utility.h"\n' + crc + '\n')

    moc = Path(run(["qmake6", "-query", "QT_HOST_LIBEXECS"])) / "moc"
    moc_sources = []
    for name in ("configparams", "configparam"):
        generated = work / f"moc_{name}.cpp"
        subprocess.run([moc, work / f"{name}.h", "-o", generated], check=True)
        moc_sources.append(generated)
    qt = work / "qt_config_oracle"
    args = shlex.split(run(["pkg-config", "--cflags", "--libs", "Qt6Widgets", "Qt6Network"]))
    subprocess.run([os.environ.get("CXX", "c++"), "-std=c++17", "-O2", "-fPIC", "-DVT_CONFIG_VERSION=4",
                    "-ffunction-sections", "-fdata-sections", "-Wl,--gc-sections", "-I", work,
                    ROOT / "tools/compat/qt_config_oracle.cpp", *moc_sources,
                    *(work / f"{name}.cpp" for name in ("configparams", "configparam", "vbytearray", "utility", "lzokay/lzokay")),
                    "-o", qt, *args], check=True)

    target = work / "target"
    subprocess.run(["cargo", "build", "--locked", "-p", "controller-core", "--example", "config_oracle",
                    "--target-dir", target], check=True, cwd=ROOT)
    return qt, target / "debug/examples/config_oracle"


def modified_values(path, destination):
    schema = ET.parse(path)
    values = ET.Element("MCConfiguration")
    ET.SubElement(values, "ConfigVersion").text = "4"
    transmitted = {entry.text for entry in schema.iterfind("./SerOrder/ser")}
    for entry in schema.iterfind("./Params/*"):
        if entry.tag not in transmitted:
            continue
        kind, transfer = entry.findtext("type"), entry.findtext("vTx", "0")
        if kind == "1":
            value = "-0.125"
        elif kind == "2":
            value = "-3" if transfer in ("2", "4", "6") else "17"
        elif kind == "3":
            value = "Test µ & <controller>"
        elif kind == "4":
            value = str(max(0, len(entry.findall("enumNames")) - 1))
        elif kind == "5":
            value = "0" if entry.findtext("valInt") == "1" else "1"
        elif kind == "6":
            value = "165"
        else:
            raise ValueError(f"unknown transmitted type {kind}")
        ET.SubElement(values, entry.tag).text = value
    ET.ElementTree(values).write(destination, encoding="UTF-8", xml_declaration=True)


def compare(checkout, work):
    qt, rust = build(checkout, work)
    qrc = export_file(checkout, "res/config/res_config.qrc", work)
    schemas = [export_file(checkout, f"res/config/{entry.text}", work)
               for entry in ET.parse(qrc).iterfind(".//file")]
    schemas.append(ROOT / "crates/controller-core/tests/fixtures/custom_schema.xml")
    cases = []
    for index, schema in enumerate(schemas):
        values = work / f"values-{index}.xml"
        modified_values(schema, values)
        cases.extend([(schema, ""), (schema, values)])
    request = "".join(f"{schema}\n{values}\n" for schema, values in cases)
    reference, port = (run([binary], input=request).splitlines() for binary in (qt, rust))
    if len(reference) != len(cases) or len(port) != len(cases):
        raise SystemExit("unexpected number of configuration oracle responses")
    for (schema, values), expected, actual in zip(cases, reference, port, strict=True):
        if expected != actual:
            raise SystemExit(f"mismatch for {schema} with {'modified' if values else 'default'} values\nQt: {expected}\nRust: {actual}")
    print(f"{len(cases)} schema signatures and configuration payloads matched the pinned Qt host")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="controller-schema-oracle-") as temp:
        compare(args.upstream.resolve(), Path(temp))


if __name__ == "__main__":
    main()
