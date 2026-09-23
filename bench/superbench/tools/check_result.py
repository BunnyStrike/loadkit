#!/usr/bin/env python3
"""Validate a superbench result file against CONTRACT.md (schema_version 1).

Usage: check_result.py <superbench_*.csv>
Exit 0 and a one-line summary when the file conforms; exit 1 with the first
violation otherwise. Engine-agnostic: any future scene's output must pass it
unchanged. Stdlib only.
"""
import csv
import json
import os
import re
import sys

META_PREFIX = "# superbench-meta: "
HEADER = ["frame", "t_ms", "frametime_ms", "gpu_ms", "zone"]
META_KEYS = {
    "schema_version", "build_id", "engine_version", "renderer", "preset",
    "resolution_requested", "resolution_applied", "vsync", "max_fps", "fullscreen",
    "adapter", "zones", "warmup_ms", "measured_ms", "frame_count", "zone_summary",
}
RECONCILE_TOL = 0.005
FRAMETIME_TOL = 0.001


def fail(msg):
    print(f"check_result: {msg}", file=sys.stderr)
    sys.exit(1)


def main(path):
    name = os.path.basename(path)
    if not re.fullmatch(r"superbench_\d{8}T\d{6}Z\.csv", name):
        fail(f"file name {name!r} is not superbench_YYYYMMDDTHHMMSSZ.csv")
    with open(path, newline="") as f:
        first = f.readline().rstrip("\r\n")
        if not first.startswith(META_PREFIX):
            fail("line 1 is not '# superbench-meta: {...}'")
        meta = json.loads(first[len(META_PREFIX):])
        rows = list(csv.reader(f))
    if set(meta) != META_KEYS:
        fail(f"meta fields differ from the contract: {sorted(set(meta) ^ META_KEYS)}")
    if meta["schema_version"] != 1:
        fail(f"schema_version {meta['schema_version']}")
    if meta["resolution_applied"] != meta["resolution_requested"]:
        fail("resolution_applied != resolution_requested")
    if meta["vsync"] != "disabled" or meta["max_fps"] != 0:
        fail(f"vsync {meta['vsync']} / max_fps {meta['max_fps']}")
    if meta["fullscreen"] != "exclusive_fullscreen":
        fail(f"fullscreen {meta['fullscreen']}")
    if not rows or rows[0] != HEADER:
        fail(f"header {rows[0] if rows else None} != {HEADER}")
    body = rows[1:]
    if len(body) != meta["frame_count"]:
        fail(f"{len(body)} rows but frame_count {meta['frame_count']}")
    zone_ids = [z["id"] for z in meta["zones"]]
    per = {z: [0, 0.0] for z in zone_ids}
    prev_t = 0.0
    for i, r in enumerate(body):
        frame, t, ft, gpu, zone = int(r[0]), float(r[1]), float(r[2]), r[3], r[4]
        if frame != i:
            fail(f"row {i}: frame {frame}")
        if ft <= 0 or t < prev_t:
            fail(f"row {i}: frametime {ft} / t_ms {t} after {prev_t}")
        if abs(ft - (t - prev_t)) > FRAMETIME_TOL:
            fail(f"row {i}: frametime_ms {ft} != t_ms delta {t - prev_t:.4f}")
        if gpu != "" and float(gpu) < 0:
            fail(f"row {i}: negative gpu_ms")
        if zone != "transition" and zone not in per:
            fail(f"row {i}: unknown zone {zone!r}")
        if zone in per:
            per[zone][0] += 1
            per[zone][1] += ft
        prev_t = t
    summary = {s["id"]: s for s in meta["zone_summary"]}
    if set(summary) != set(zone_ids) or len(meta["zone_summary"]) != len(zone_ids):
        fail("zone_summary does not list every zone exactly once")
    for z, (n, total) in per.items():
        if n == 0:
            fail(f"zone {z} has no measured frames")
        if summary[z]["frames"] != n:
            fail(f"zone {z}: zone_summary frames {summary[z]['frames']}, rows {n}")
        avg = 1000.0 * n / total
        claimed = summary[z]["avg_fps"]
        if claimed <= 0 or abs(avg - claimed) / claimed > RECONCILE_TOL:
            fail(f"zone {z}: zone_summary avg_fps {claimed}, rows give {avg:.3f}")
    zones = ", ".join(f"{z} {1000.0 * n / total:.1f} fps" for z, (n, total) in per.items())
    print(f"ok: {len(body)} frames, build {meta['build_id']}, {meta['resolution_applied']} {meta['preset']}: {zones}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        fail("usage: check_result.py <superbench_*.csv>")
    main(sys.argv[1])
