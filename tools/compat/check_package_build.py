#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Build a package through the isolated Qt host and check its Qt-format fields."""

import json
from pathlib import Path
import subprocess
import tempfile
import zlib

ROOT = Path(__file__).resolve().parents[2]


def fields(archive):
    raw = zlib.decompress(archive[4:])
    assert len(raw) == int.from_bytes(archive[:4], "big")
    marker, raw = raw.split(b"\0", 1)
    assert marker == b"VESC Packet"
    result = {}
    while raw:
        name, raw = raw.split(b"\0", 1)
        size = int.from_bytes(raw[:4], "big")
        result[name.decode()] = raw[4:4 + size]
        raw = raw[4 + size:]
    return result


def main():
    subprocess.run(["cargo", "build", "--locked", "-p", "controller-cli"], cwd=ROOT, check=True)
    cli = ROOT / "target/debug/controller-cli"
    with tempfile.TemporaryDirectory(prefix="package-check-") as directory:
        root = Path(directory)
        descriptor = root / "pkgdesc.qml"
        descriptor.write_text('''import QtQuick 2.15

Item {
    property string pkgName: "Local Fixture"
    property string pkgDescriptionMd: "readme.md"
    property string pkgLisp: "program.lisp"
    property string pkgQml: "ui.qml"
    property bool pkgQmlIsFullscreen: true
    property string pkgOutput: "fixture.vescpkg"
}
''')
        source = b'(import "data.bin" \'payload)\n(+ 1 2)\n'
        raw_file = b"\xef\0\x93"
        qml = b"import QtQuick 2.15\nItem {}\n"
        (root / "program.lisp").write_bytes(source)
        (root / "data.bin").write_bytes(raw_file)
        (root / "ui.qml").write_bytes(qml)
        (root / "readme.md").write_text("# Test fixture\n")
        path = root / "fixture.vescpkg"
        subprocess.run([cli, "build-package", descriptor, path], cwd=ROOT, check=True)
        data = fields(path.read_bytes())
        assert data["name"] == b"Local Fixture"
        assert data["qmlFile"] == qml
        assert data["pkgDescQml"] == descriptor.read_bytes()
        assert data["description_md"] == b"# Test fixture\n"
        assert b"<h1>Test fixture</h1>" in data["description"]
        assert data["qmlIsFullscreen"] == b"\1"
        assert source in data["lispData"] and data["lispData"].endswith(raw_file + b"\0")
        summary = json.loads(subprocess.check_output([cli, "package-info", path], text=True))
        assert summary["name"] == "Local Fixture"
        assert summary["has_qml"] and summary["has_lisp"] and summary["fullscreen"]
    print("Qt descriptor, LispBM bundle, package builder and package inspector agreed")


if __name__ == "__main__":
    main()
