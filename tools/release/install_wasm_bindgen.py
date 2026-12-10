#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Install the matching, digest-checked wasm-bindgen executable in CI."""

import hashlib
import io
import os
from pathlib import Path
import tarfile
from urllib.request import urlopen

VERSION = "0.2.130"
# Asset digests from the upstream wasm-bindgen 0.2.130 GitHub release.
ASSETS = {
    ("Linux", "X64"): ("x86_64-unknown-linux-musl", "9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f"),
    ("macOS", "X64"): ("x86_64-apple-darwin", "eb209c115b7cb95832423c1aa3f4d06d6c53f63ef74fc4b6fb79ef0b2eea5f10"),
    ("macOS", "ARM64"): ("aarch64-apple-darwin", "b90ddb9357f584b1af897d58ad77e4cce2b48fc17e2a967bc249a87f72809444"),
    ("Windows", "X64"): ("x86_64-pc-windows-msvc", "844d23f1b56097549b936dd2e0d561fadebc1e8c9e985d5068b6b919654104ad"),
}


def main():
    runner_os = os.environ["RUNNER_OS"]
    target, expected = ASSETS[(runner_os, os.environ["RUNNER_ARCH"])]
    asset = f"wasm-bindgen-{VERSION}-{target}"
    url = f"https://github.com/wasm-bindgen/wasm-bindgen/releases/download/{VERSION}/{asset}.tar.gz"
    with urlopen(url, timeout=60) as response:
        archive = response.read(64 * 1024 * 1024)
    if hashlib.sha256(archive).hexdigest() != expected:
        raise SystemExit(f"Unexpected digest for {asset}")

    name = "wasm-bindgen.exe" if runner_os == "Windows" else "wasm-bindgen"
    binary = Path(os.environ["RUNNER_TEMP"]) / name
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        member = tar.getmember(f"{asset}/{name}")
        if not member.isfile():
            raise SystemExit(f"Missing executable in {asset}")
        with tar.extractfile(member) as source:
            binary.write_bytes(source.read())
    binary.chmod(0o755)
    with Path(os.environ["GITHUB_ENV"]).open("a", encoding="utf-8") as environment:
        environment.write(f"WASM_BINDGEN={binary}\n")


if __name__ == "__main__":
    main()
