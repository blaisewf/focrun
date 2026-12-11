#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Measure Linux release executable size, time to mapped window, and idle resources."""

import argparse
import collections
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
import statistics
import subprocess
import tempfile
import time

CLOCK_TICKS = os.sysconf("SC_CLK_TCK")
TITLE = {
    "upstream": r"[Vv][Ee][Ss][Cc] [Tt][Oo][Oo][Ll]",
    "studio": r"^Controller Studio$",
    "studio_baseline": r"^Controller Studio$",
}


def process_tree(pid):
    descendants = collections.defaultdict(list)
    cpu = {}
    for stat in Path("/proc").glob("[0-9]*/stat"):
        try:
            # The parenthesized process name can contain spaces and parentheses.
            _, metadata = stat.read_text(errors="replace").rsplit(")", 1)
            fields = metadata.split()
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue
        child = int(stat.parent.name)
        descendants[int(fields[1])].append(child)
        cpu[child] = (int(fields[11]) + int(fields[12])) / CLOCK_TICKS
    pids = [pid]
    for parent in pids:
        pids.extend(descendants[parent])
    return {pid: cpu[pid] for pid in pids if pid in cpu}


def pss_kib(pids):
    usage = 0
    for pid in pids:
        try:
            text = Path(f"/proc/{pid}/smaps_rollup").read_text()
        except (FileNotFoundError, ProcessLookupError):
            continue
        usage += next(int(line.split()[1]) for line in text.splitlines() if line.startswith("Pss:"))
    return usage


def wait_for_window(proc, title, start):
    command = ["xdotool", "search", "--onlyvisible", "--all", "--pid", str(proc.pid), "--name", title]
    while time.perf_counter() - start < 15:
        window = subprocess.run(command, capture_output=True, timeout=1)
        if window.returncode == 0 and window.stdout.strip():
            return (time.perf_counter() - start) * 1000
        if proc.poll() is not None:
            raise RuntimeError(f"Application exited before mapping a window with {proc.returncode}")
        time.sleep(0.01)
    raise RuntimeError("The X11 window search timed out")


def measure(binary, title, env, root, settle_seconds, idle_seconds):
    with (root / "log.txt").open("w+") as log:
        start = time.perf_counter()
        proc = subprocess.Popen([binary], env=env, stdout=log, stderr=log, start_new_session=True)
        try:
            mapped_ms = wait_for_window(proc, title, start)
            # Give processes and rendering time to settle before the idle interval.
            time.sleep(settle_seconds)
            before = process_tree(proc.pid)
            cpu_at = time.perf_counter()
            time.sleep(idle_seconds)
            after = process_tree(proc.pid)
            cpu_elapsed = time.perf_counter() - cpu_at
            if proc.poll() is not None:
                raise RuntimeError(f"Application exited during idle measurement with {proc.returncode}")
            used_cpu = sum(seconds - before.get(pid, 0) for pid, seconds in after.items())
            return {
                "window_mapped_ms": mapped_ms,
                "idle_pss_kib": pss_kib(after),
                "idle_cpu_percent_one_core": used_cpu * 100 / cpu_elapsed,
                "processes": len(after),
            }
        except (RuntimeError, subprocess.SubprocessError) as error:
            log.seek(0)
            raise RuntimeError(f"{binary.name}: {error}\n{log.read()[-6000:]}") from error
        finally:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()


def stripped_bytes(binary, work):
    output = work / (binary.name + ".stripped")
    subprocess.run(["strip", "--strip-unneeded", "-o", output, binary], check=True)
    return output.stat().st_size


def sha256(binary):
    with binary.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def profile_environment(work, label):
    env = os.environ.copy()
    # Use isolated settings and caches, preserving access to the caller's X server.
    for name in ("config", "cache", "data", "state"):
        location = work / name
        location.mkdir()
        env["XDG_" + name.upper() + "_HOME"] = str(location)
    env.update(GDK_BACKEND="x11", QT_QPA_PLATFORM="xcb", LIBGL_ALWAYS_SOFTWARE="1")
    if label == "upstream":
        # Measure the main window after onboarding, with every other preference at its default.
        settings = work / "config" / "VESC" / "VESC Tool.conf"
        settings.parent.mkdir()
        settings.write_text("[General]\nintroVersion=1\nintro_done=true\n")
    return env


def run_trial(executables, work, samples, settle_seconds, idle_seconds):
    results = {
        label: {"sha256": sha256(path), "stripped_executable_bytes": stripped_bytes(path, work), "samples": []}
        for label, path in executables.items()
    }
    order = list(executables)
    for label, executable in executables.items():
        root = work / f"{label}-warmup"
        root.mkdir()
        measure(executable, TITLE[label], profile_environment(root, label), root, settle_seconds, idle_seconds)
    for index in range(samples):
        for label in order:
            root = work / f"{label}-{index}"
            root.mkdir()
            env = profile_environment(root, label)
            result = measure(executables[label], TITLE[label], env, root, settle_seconds, idle_seconds)
            results[label]["samples"].append(result)
        order = order[1:] + order[:1]
    for data in results.values():
        data["median"] = {
            field: statistics.median(sample[field] for sample in data["samples"])
            for field in data["samples"][0]
        }
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path, help="release VESC Tool executable")
    parser.add_argument("studio", type=Path, help="release Controller Studio executable")
    parser.add_argument("--studio-baseline", type=Path, help="include a prior Controller Studio release build")
    parser.add_argument("--samples", type=int, default=5)
    parser.add_argument("--idle-seconds", type=float, default=2)
    parser.add_argument("--settle-seconds", type=float, default=8)
    parser.add_argument("--upstream-revision", help="Git revision of the upstream build")
    args = parser.parse_args()
    if args.samples < 1 or args.idle_seconds <= 0 or args.settle_seconds < 0:
        parser.error("samples and idle duration must be positive, and settling time must be nonnegative")
    if not os.environ.get("DISPLAY"):
        parser.error("launch this benchmark under an isolated Xvfb display")
    with tempfile.TemporaryDirectory(prefix="controller-app-bench-") as work:
        executables = {"upstream": args.upstream.resolve(strict=True), "studio": args.studio.resolve(strict=True)}
        if args.studio_baseline:
            executables["studio_baseline"] = args.studio_baseline.resolve(strict=True)
        result = run_trial(executables, Path(work), args.samples, args.settle_seconds, args.idle_seconds)
    print(json.dumps({
        "platform": platform.platform(),
        "upstream_revision": args.upstream_revision,
        "screen": "X11 under Xvfb with software rendering",
        "samples": args.samples,
        "idle_seconds": args.idle_seconds,
        "settle_seconds": args.settle_seconds,
        "window_poll_seconds": 0.01,
        "warm_file_cache": True,
        "fresh_xdg_app_profile_per_launch": True,
        "upstream_profile_has_completed_onboarding": True,
        "results": result,
    }, indent=2))


if __name__ == "__main__":
    main()
