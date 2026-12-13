#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Verify the version and assemble downloadable Controller Studio artifacts."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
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
    ext = ".exe" if name.startswith("windows") else ""
    cli_bins = [f"cs{ext}", f"controller-studio{ext}", f"controller-cli{ext}"]
    with ZipFile(output / f"controller-cli-{release}-{name}.zip", "x", ZIP_DEFLATED) as archive:
        for cli_name in cli_bins:
            cli = ROOT / "target" / target / "release" / cli_name
            archive.write(cli, cli_name)
        archive.write(ROOT / "LICENSE", "LICENSE")
        archive.write(WORKBENCH / "public" / "NOTICES.txt", "NOTICES.txt")
        archive.write(ROOT / "README.md", "README.md")
    for source, destination in installers:
        shutil.copyfile(source, destination)


def web(output):
    export = WORKBENCH / "out"
    for path in ("index.html", "offline-worker.js", "wasm/controller_wasm_bg.wasm", "LICENSE.txt", "Inter-OFL.txt", "NOTICES.txt"):
        if not (export / path).is_file():
            raise SystemExit(f"Static export is missing {path}")
    with ZipFile(output / f"controller-studio-{version()}-web.zip", "x", ZIP_DEFLATED) as archive:
        for path in sorted(export.rglob("*")):
            if path.is_file():
                archive.write(path, path.relative_to(export))


def source(output):
    prefix = f"controller-studio-{version()}"
    archive = output / f"{prefix}-source.tar.gz"
    with archive.open("xb") as stream:
        subprocess.run(["git", "archive", "--format=tar.gz", f"--prefix={prefix}/", "HEAD"],
                       cwd=ROOT, stdout=stream, check=True)


def verify(output):
    release = version()
    prefix = f"controller-studio-{release}"
    names = {f"{prefix}-source.tar.gz", f"{prefix}-web.zip"}
    for platform, bundles in DESKTOP.values():
        names.add(f"controller-cli-{release}-{platform}.zip")
        names.update(f"{prefix}-{platform}{suffix}" for suffix in bundles.values())
    actual = {file.name for file in output.glob("controller-*") if file.is_file() and file.stat().st_size}
    if names != actual:
        raise SystemExit(f"Release assets differ from the build matrix. Missing {sorted(names - actual)}. Unexpected {sorted(actual - names)}.")
    print(f"Verified all {len(names)} expected release assets are present and nonempty")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("version")
    desktop_command = commands.add_parser("desktop")
    desktop_command.add_argument("target", choices=DESKTOP)
    desktop_command.add_argument("output", type=Path)
    for command in ("web", "source", "verify"):
        commands.add_parser(command).add_argument("output", type=Path)
    args = parser.parse_args()
    if args.command == "version":
        print(version())
    else:
        args.output.mkdir(parents=True, exist_ok=True)
        if args.command == "desktop":
            desktop(args.target, args.output)
        elif args.command == "web":
            web(args.output)
        elif args.command == "source":
            source(args.output)
        else:
            verify(args.output)


if __name__ == "__main__":
    main()
