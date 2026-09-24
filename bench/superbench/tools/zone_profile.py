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

--hitches prints, for each file, the worst frame of every transition run, as a
multiple of the lap's median frametime. A zone switch happens at the start of
the transition run before its zone, so that run's worst frame is the switch's
cost. --max-hitch-ratio R fails when any switch run's worst frame exceeds
R x median (the run after the last zone, "tail", holds no switch and is never
failed).
"""
import argparse
import csv
import json
import statistics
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


def hitches(path):
    """(meta, lap median frametime, [(label, worst frametime)]) for one result file."""
    with open(path, newline="") as f:
        meta = json.loads(f.readline()[len(META_PREFIX):])
        rows = list(csv.DictReader(f))
    median = statistics.median(float(r["frametime_ms"]) for r in rows)
    segments = []
    run = []
    for r in rows:
        if r["zone"] == "transition":
            run.append(float(r["frametime_ms"]))
            continue
        if run:
            segments.append(("into " + r["zone"], max(run)))
            run = []
    if run:
        segments.append(("tail", max(run)))
    return meta, median, segments


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--min-fps", type=float, default=10.0)
    ap.add_argument("--hitches", action="store_true", help="print each zone switch's worst transition frame")
    ap.add_argument("--max-hitch-ratio", type=float, default=None, help="fail if a switch frame exceeds this multiple of the lap median")
    ap.add_argument("files", nargs="+")
    args = ap.parse_args()
    runs = [load(p) for p in args.files]
    ids = [z["id"] for z in runs[0][0]["zones"]]
    print("display " + runs[0][0]["resolution_applied"] + ", build " + runs[0][0]["build_id"])
    print("zone".ljust(13) + "".join(f"| {m['preset'] + ' ' + m['resolution_applied']:<24}" for m, _ in runs))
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
    if args.hitches or args.max_hitch_ratio is not None:
        for p in args.files:
            meta, median, segments = hitches(p)
            print(f"hitches {meta['preset']} {meta['resolution_applied']}: lap median {median:.2f} ms")
            for label, worst in segments:
                print(f"  {label:<18}{worst:9.2f} ms {worst / median:6.1f}x")
                if args.max_hitch_ratio is not None and label != "tail" and worst > args.max_hitch_ratio * median:
                    failures.append(f"{meta['preset']} {label}: {worst:.1f} ms is {worst / median:.1f}x the median (max {args.max_hitch_ratio}x)")
    for f in failures:
        print("FAIL:", f, file=sys.stderr)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
