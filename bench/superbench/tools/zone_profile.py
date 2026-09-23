#!/usr/bin/env python3
"""Per-zone profile table for superbench result files, one file per preset.
Also runs the S3 sanity checks.

Usage: zone_profile.py [--min-fps N] <result.csv>...
Give the files in increasing preset order (low -> ultra).

Checks:
- The FIRST (lowest) preset: every zone reaches at least --min-fps.
- Across presets: no zone gets more than 3% faster from a lower preset to a
  higher one. That is monotonic within noise.

The GPU share (mean gpu_ms / mean frametime_ms) is printed for the record.
Whether each zone's GPU/CPU lean matches its intent is judged by a human (S4
repeats this on hardware).
"""
import argparse
import csv
import json
import sys

META_PREFIX = "# superbench-meta: "
MONOTONIC_TOL = 0.03


def load(path):
    with open(path, newline="") as f:
        meta = json.loads(f.readline()[len(META_PREFIX):])
        rows = list(csv.DictReader(f))
    zones = {}
    for z in meta["zones"]:
        zr = [r for r in rows if r["zone"] == z["id"]]
        ft = [float(r["frametime_ms"]) for r in zr]
        gpu = [float(r["gpu_ms"]) for r in zr if r["gpu_ms"] != ""]
        avg = 1000.0 * len(ft) / sum(ft)
        share = (sum(gpu) / len(gpu)) / (sum(ft) / len(ft)) if gpu and len(gpu) == len(ft) else None
        zones[z["id"]] = (avg, share)
    return meta, zones


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--min-fps", type=float, default=10.0)
    ap.add_argument("files", nargs="+")
    args = ap.parse_args()
    runs = [load(p) for p in args.files]
    ids = [z["id"] for z in runs[0][0]["zones"]]
    print("display " + runs[0][0]["resolution_applied"] + ", build " + runs[0][0]["build_id"])
    print("zone".ljust(13) + "".join(f"| {m['preset']:<24}" for m, _ in runs))
    for zid in ids:
        cells = ""
        for _, zones in runs:
            avg, share = zones[zid]
            gpu = f"gpu {share:.2f}" if share is not None else "gpu n/a "
            cells += f"| {avg:8.1f} fps  {gpu:<10}"
        print(zid.ljust(13) + cells)
    failures = []
    low_meta, low = runs[0]
    for zid in ids:
        if low[zid][0] < args.min_fps:
            failures.append(f"{zid} at {low_meta['preset']}: {low[zid][0]:.1f} fps < {args.min_fps}")
        for (m0, z0), (m1, z1) in zip(runs, runs[1:]):
            if z1[zid][0] > z0[zid][0] * (1 + MONOTONIC_TOL):
                failures.append(f"{zid}: {m1['preset']} ({z1[zid][0]:.1f} fps) is faster than {m0['preset']} ({z0[zid][0]:.1f} fps)")
    for f in failures:
        print("FAIL:", f, file=sys.stderr)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
