#!/usr/bin/env python3
"""Reproducibility check (superbench spec §8.4.2).

Runs of the same build, preset and resolution must give per-zone average fps
with a coefficient of variation (sample stdev / mean) below --max-cv (default
2 %). ZONE_MAX_CV overrides that default for specific zones; every zone not
listed there uses --max-cv.

Usage: repro.py [--max-cv 0.02] <result.csv>...   (at least 3 files)

Per-zone avg_fps is each file's zone_summary: the harness's own figure, which
rigbench reconciles against the rows. The headline is printed for the record
but is not gated; it is ZONE FRAMES ONLY (S4 operator decision, 2026-09-23):
transition frames carry each zone switch's one-off cost and are excluded, to
match rigbench's own headline (capture.SuperbenchRun.HeadlineTrace). It is
derived from zone_summary alone (sum of zone frames, over sum of each zone's
own frames/avg_fps time), not from frame_count/measured_ms, which still spans
the whole lap including transitions.

ZONE_MAX_CV (operator decision, S4a, 2026-09-23): drawcalls is
CPU-submission-bound and tracks the CPU boost clock (amd-pstate-epp, balanced
profile), not the GPU. Across 10 passes on the Steam Machine its CV was
3.07 % while gpu_ms stayed flat -- a real but CPU-clock-driven source of
variance, not a content/GPU problem -- so drawcalls alone gets a 5 % bar;
every other zone keeps the 2 % default.
"""
import argparse
import json
import statistics
import sys

META_PREFIX = "# superbench-meta: "

# Per-zone CV overrides (operator decision, S4a, 2026-09-23). A zone not
# listed here uses --max-cv (default 2 %). See the module docstring.
ZONE_MAX_CV = {"drawcalls": 0.05}


def read_meta(path):
    with open(path, newline="") as f:
        return json.loads(f.readline()[len(META_PREFIX):])


def zone_headline_fps(meta):
    """The headline, zone frames only (S4, 2026-09-23): transitions excluded,
    matching rigbench's capture.SuperbenchRun.HeadlineTrace. Derived from
    zone_summary alone - sum of each zone's frames, over the sum of each
    zone's own elapsed time (frames / avg_fps) - never from frame_count /
    measured_ms, which still spans transitions."""
    total_frames = sum(s["frames"] for s in meta["zone_summary"])
    total_seconds = sum(s["frames"] / s["avg_fps"] for s in meta["zone_summary"])
    return total_frames / total_seconds


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-cv", type=float, default=0.02)
    ap.add_argument("files", nargs="+")
    args = ap.parse_args()
    if len(args.files) < 3:
        print("repro: need at least 3 result files", file=sys.stderr)
        sys.exit(2)
    metas = [read_meta(p) for p in args.files]
    keys = {(m["build_id"], m["preset"], m["resolution_applied"]) for m in metas}
    if len(keys) != 1:
        print(f"repro: files differ in build/preset/resolution: {sorted(keys)}", file=sys.stderr)
        sys.exit(2)
    build, preset, resolution = next(iter(keys))
    print(f"build {build}, {resolution} {preset}, {len(metas)} passes")
    print(f"{'zone':<13}{'mean fps':>10}{'stdev':>9}{'cv':>9}{'limit':>9}")
    series = []
    for z in metas[0]["zones"]:
        series.append((z["id"], [next(s["avg_fps"] for s in m["zone_summary"] if s["id"] == z["id"]) for m in metas]))
    series.append(("headline", [zone_headline_fps(m) for m in metas]))
    failures = []
    for zid, fps in series:
        mean = statistics.mean(fps)
        cv = statistics.stdev(fps) / mean
        limit = ZONE_MAX_CV.get(zid, args.max_cv)
        limit_str = f"{limit * 100:.1f}%" if zid != "headline" else "n/a"
        print(f"{zid:<13}{mean:>10.1f}{statistics.stdev(fps):>9.2f}{cv * 100:>8.2f}%{limit_str:>9}")
        if zid != "headline" and cv >= limit:
            failures.append(f"{zid}: cv {cv * 100:.2f}% >= {limit * 100:.1f}%")
    for f in failures:
        print("FAIL:", f, file=sys.stderr)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
