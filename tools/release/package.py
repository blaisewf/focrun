#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Verify the version and assemble downloadable Controller Studio artifacts."""

import argparse
import json
import os
from pathlib import Path
import shutil
import tomllib
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[2]
WORKBENCH = ROOT / "apps" / "workbench"
TAURI = WORKBENCH / "src-tauri"

DESKTOP = {
    "x86_64-unknown-linux-gnu": ("linux-x64", {"deb": ".deb", "appimage": ".AppImage"}),
    "x86_64-pc-windows-msvc": ("windows-x64", {"nsis": ".exe"}),
    "x86_64-apple-darwin": ("macos-x64", {"dmg": ".dmg"}),
    "aarch64-apple-darwin": ("macos-arm64", {"dmg": ".dmg"}),
}


def version():
    files = [
        TAURI / "tauri.conf.json",
        WORKBENCH / "package.json",
        WORKBENCH / "package-lock.json",
    ]
    versions = {path: json.loads(path.read_text(encoding="utf-8"))["version"] for path in files}
    for path in (TAURI / "Cargo.toml", ROOT / "crates/controller-cli/Cargo.toml"):
        versions[path] = tomllib.loads(path.read_text(encoding="utf-8"))["package"]["version"]
    if len(set(versions.values())) != 1:
        detail = "\n".join(f"{path.relative_to(ROOT)} {value}" for path, value in versions.items())
        raise SystemExit(f"Release versions disagree\n{detail}")
    result = next(iter(versions.values()))
    if os.environ.get("GITHUB_REF_TYPE") == "tag" and os.environ.get("GITHUB_REF_NAME") != f"v{result}":
        raise SystemExit(f"The tag must be v{result} to match this commit")
    return result


def desktop(target, output):
    name, bundles = DESKTOP[target]
    release = version()
    prefix = f"controller-studio-{release}-{name}"
    bundle_root = TAURI / "target" / target / "release" / "bundle"
    installers = []
    for bundle, suffix in bundles.items():
        candidates = sorted((bundle_root / bundle).glob(f"*{suffix}"))
        if len(candidates) != 1:
            raise SystemExit(f"Expected one {bundle} installer in {bundle_root / bundle}")
        installers.append((candidates[0], output / (prefix + suffix)))
    cli_name = "controller-cli.exe" if name.startswith("windows") else "controller-cli"
    cli = ROOT / "target" / target / "release" / cli_name
    with ZipFile(output / f"controller-cli-{release}-{name}.zip", "x", ZIP_DEFLATED) as archive:
        archive.write(cli, cli_name)
        archive.write(ROOT / "LICENSE", "LICENSE")
        archive.write(ROOT / "README.md", "README.md")
    for source, destination in installers:
        shutil.copyfile(source, destination)


def web(output):
    export = WORKBENCH / "out"
    for path in ("index.html", "offline-worker.js", "wasm/controller_wasm_bg.wasm", "LICENSE.txt"):
        if not (export / path).is_file():
            raise SystemExit(f"Static export is missing {path}")
    with ZipFile(output / f"controller-studio-{version()}-web.zip", "x", ZIP_DEFLATED) as archive:
        for path in sorted(export.rglob("*")):
            if path.is_file():
                archive.write(path, path.relative_to(export))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("version")
    desktop_command = commands.add_parser("desktop")
    desktop_command.add_argument("target", choices=DESKTOP)
    desktop_command.add_argument("output", type=Path)
    web_command = commands.add_parser("web")
    web_command.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.command == "version":
        print(version())
    else:
        args.output.mkdir(parents=True, exist_ok=True)
        if args.command == "desktop":
            desktop(args.target, args.output)
        else:
            web(args.output)


if __name__ == "__main__":
    main()
