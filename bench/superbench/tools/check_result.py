#!/usr/bin/env python3
"""Validate a superbench result file against CONTRACT.md (schema_version 1).

Usage: check_result.py <superbench_*.csv>
Exit 0 and a one-line summary when the file conforms; exit 1 with the first
violation otherwise. Engine-agnostic: any future scene's output must pass it
unchanged. It deliberately does NOT check `renderer` (an engine-specific,
free-form string like "forward_plus/vulkan") — a future engine's renderer
name must not need a change here. Stdlib only.
"""
import csv
import json
import math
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
PRESETS = {"low", "medium", "high", "ultra"}
ZONE_ID_RE = re.compile(r"^[a-z0-9_]+$")
RECONCILE_TOL = 0.005
FRAMETIME_TOL = 0.001
MEASURED_MS_TOL = 0.001


def fail(msg):
    print(f"check_result: {msg}", file=sys.stderr)
    sys.exit(1)


def _is_int(x):
    """True only for a real int: type(x) is int excludes bool (an int subclass) and float."""
    return type(x) is int


def _is_finite_number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def _check_adapter(adapter):
    if not isinstance(adapter, dict):
        fail(f"adapter {adapter!r} is not an object")
    for k in ("name", "vendor", "api_version"):
        if not isinstance(adapter.get(k), str):
            fail(f"adapter.{k} is not a string")


def _check_zones(zones):
    if not isinstance(zones, list) or not zones:
        fail(f"zones {zones!r} is not a non-empty list")
    prev_end = None
    for z in zones:
        if not isinstance(z, dict):
            fail(f"zone {z!r} is not an object")
        for k in ("id", "name"):
            if not isinstance(z.get(k), str):
                fail(f"zone {z!r} missing string {k}")
        for k in ("t_start_ms", "t_end_ms"):
            if not _is_finite_number(z.get(k)):
                fail(f"zone {z.get('id')!r}: {k} is not a finite number")
        zid = z["id"]
        if zid == "transition" or not ZONE_ID_RE.fullmatch(zid):
            fail(f"zone id {zid!r} must match ^[a-z0-9_]+$ and must not be 'transition'")
        start, end = z["t_start_ms"], z["t_end_ms"]
        if end <= start:
            fail(f"zone {zid}: t_end_ms {end} <= t_start_ms {start}")
        if prev_end is not None and start < prev_end:
            fail(f"zone {zid}: starts at {start}, before the previous zone ends at {prev_end}")
        prev_end = end


def _check_zone_summary(summary, zone_ids):
    if not isinstance(summary, list):
        fail(f"zone_summary {summary!r} is not a list")
    seen = set()
    for s in summary:
        if not isinstance(s, dict):
            fail(f"zone_summary entry {s!r} is not an object")
        if not isinstance(s.get("id"), str):
            fail(f"zone_summary entry {s!r} missing string id")
        if not _is_int(s.get("frames")):
            fail(f"zone_summary[{s.get('id')!r}].frames is not an int")
        if not _is_finite_number(s.get("avg_fps")):
            fail(f"zone_summary[{s.get('id')!r}].avg_fps is not a finite number")
        seen.add(s["id"])
    if seen != set(zone_ids) or len(summary) != len(zone_ids):
        fail("zone_summary does not list every zone exactly once")


def main(path):
    name = os.path.basename(path)
    if not re.fullmatch(r"superbench_\d{8}T\d{6}Z\.csv", name):
        fail(f"file name {name!r} is not superbench_YYYYMMDDTHHMMSSZ.csv")
    with open(path, newline="") as f:
        first = f.readline().rstrip("\r\n")
        if not first.startswith(META_PREFIX):
            fail("line 1 is not '# superbench-meta: {...}'")
        try:
            meta = json.loads(first[len(META_PREFIX):])
        except json.JSONDecodeError as e:
            fail(f"meta line is not valid JSON: {e}")
        rows = list(csv.reader(f))

    if not isinstance(meta, dict) or set(meta) != META_KEYS:
        diff = sorted(set(meta) ^ META_KEYS) if isinstance(meta, dict) else meta
        fail(f"meta fields differ from the contract: {diff}")

    if not _is_int(meta["schema_version"]) or meta["schema_version"] != 1:
        fail(f"schema_version {meta['schema_version']!r}")
    if meta["preset"] not in PRESETS:
        fail(f"preset {meta['preset']!r} not one of {sorted(PRESETS)}")
    if meta["resolution_applied"] != meta["resolution_requested"]:
        fail("resolution_applied != resolution_requested")
    if meta["vsync"] != "disabled" or not _is_int(meta["max_fps"]) or meta["max_fps"] != 0:
        fail(f"vsync {meta['vsync']!r} / max_fps {meta['max_fps']!r}")
    if meta["fullscreen"] != "exclusive_fullscreen":
        fail(f"fullscreen {meta['fullscreen']!r}")
    if not _is_int(meta["frame_count"]):
        fail(f"frame_count {meta['frame_count']!r} is not an int")
    if not _is_finite_number(meta["warmup_ms"]) or meta["warmup_ms"] < 0:
        fail(f"warmup_ms {meta['warmup_ms']!r} is not a non-negative finite number")
    if not _is_finite_number(meta["measured_ms"]) or meta["measured_ms"] < 0:
        fail(f"measured_ms {meta['measured_ms']!r} is not a non-negative finite number")
    _check_adapter(meta["adapter"])
    _check_zones(meta["zones"])
    zone_ids = [z["id"] for z in meta["zones"]]
    _check_zone_summary(meta["zone_summary"], zone_ids)

    if not rows or rows[0] != HEADER:
        fail(f"header {rows[0] if rows else None} != {HEADER}")
    body = rows[1:]
    if len(body) != meta["frame_count"]:
        fail(f"{len(body)} rows but frame_count {meta['frame_count']}")

    per = {z: [0, 0.0] for z in zone_ids}
    prev_t = 0.0
    last_t = 0.0
    for i, r in enumerate(body):
        if len(r) != 5:
            fail(f"row {i}: {len(r)} columns, want 5")
        try:
            frame = int(r[0])
            t = float(r[1])
            ft = float(r[2])
        except ValueError as e:
            fail(f"row {i}: {e}")
        gpu, zone = r[3], r[4]
        if frame != i:
            fail(f"row {i}: frame {frame}")
        if not math.isfinite(t) or not math.isfinite(ft):
            fail(f"row {i}: non-finite t_ms {t!r} / frametime_ms {ft!r}")
        if ft <= 0 or t < prev_t:
            fail(f"row {i}: frametime {ft} / t_ms {t} after {prev_t}")
        if abs(ft - (t - prev_t)) > FRAMETIME_TOL:
            fail(f"row {i}: frametime_ms {ft} != t_ms delta {t - prev_t:.4f}")
        if gpu != "":
            try:
                gpu_val = float(gpu)
            except ValueError as e:
                fail(f"row {i}: gpu_ms {e}")
            if not math.isfinite(gpu_val) or gpu_val < 0:
                fail(f"row {i}: gpu_ms {gpu_val!r} is not a non-negative finite number")
        if zone != "transition" and zone not in per:
            fail(f"row {i}: unknown zone {zone!r}")
        if zone in per:
            per[zone][0] += 1
            per[zone][1] += ft
        prev_t = t
        last_t = t

    if body and abs(meta["measured_ms"] - last_t) > MEASURED_MS_TOL:
        fail(f"measured_ms {meta['measured_ms']} != last row's t_ms {last_t}")

    summary = {s["id"]: s for s in meta["zone_summary"]}
    for z, (n, total) in per.items():
        if n == 0:
            fail(f"zone {z} has no measured frames")
        if summary[z]["frames"] != n:
            fail(f"zone {z}: zone_summary frames {summary[z]['frames']}, rows {n}")
        avg = 1000.0 * n / total
        claimed = summary[z]["avg_fps"]
        if claimed <= 0 or abs(avg - claimed) / claimed > RECONCILE_TOL:
            fail(f"zone {z}: zone_summary avg_fps {claimed}, rows give {avg:.3f}")
    zones_txt = ", ".join(f"{z} {1000.0 * n / total:.1f} fps" for z, (n, total) in per.items())
    print(f"ok: {len(body)} frames, build {meta['build_id']}, {meta['resolution_applied']} {meta['preset']}: {zones_txt}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        fail("usage: check_result.py <superbench_*.csv>")
    try:
        main(sys.argv[1])
    except SystemExit:
        raise
    except Exception as e:
        # Never let a malformed file surface as a Python traceback: any parsing
        # or missing-key problem this function's own checks didn't already
        # catch by name still becomes a normal "check_result: " exit 1.
        fail(f"malformed result file: {e!r}")
