#!/usr/bin/env python3
"""MangoHud cross-check (superbench spec §8.4 step 1).

Compares superbench's self-timed measured lap with MangoHud's log of the same
process, where MangoHud ran with its HUD hidden.

Usage: mangohud_crosscheck.py <superbench_*.csv> <mangohud log .csv>

Which part of the MangoHud log to use:
- MangoHud logs the whole process: settle, warm-up and the measured lap.
- The harness quits right after the measured lap.
- So the measured lap is the LAST measured_ms of MangoHud's log, selected by its
  `elapsed` column (nanoseconds).

Both sides use the same formulas:
- avg fps = 1000 * frames / sum(frametime_ms)
- p99 = the nearest-rank 99th-percentile frametime

Pass conditions:
- avg fps within 1 %
- p99 within 5 % (spec §8.4)
- MangoHud logged every frame: its frame count in the window is within 5 % of
  superbench's. Otherwise MangoHud was sampling rather than logging per frame,
  and the comparison is meaningless.
"""
import csv
import json
import math
import sys

META_PREFIX = "# superbench-meta: "
AVG_TOL = 0.01
P99_TOL = 0.05
COUNT_TOL = 0.05


def summarize(frametimes):
    s = sorted(frametimes)
    return 1000.0 * len(s) / sum(s), s[max(0, math.ceil(0.99 * len(s)) - 1)]


def superbench_frames(path):
    with open(path, newline="") as f:
        meta = json.loads(f.readline()[len(META_PREFIX):])
        return meta, [float(r["frametime_ms"]) for r in csv.DictReader(f)]


def mangohud_frames(path, window_ms):
    with open(path, newline="") as f:
        lines = list(csv.reader(f))
    header_at = next((i for i, row in enumerate(lines) if "frametime" in row and "elapsed" in row), None)
    if header_at is None:
        print(f"mangohud_crosscheck: {path} has no header naming frametime and elapsed", file=sys.stderr)
        sys.exit(2)
    header = lines[header_at]
    ft_col, el_col = header.index("frametime"), header.index("elapsed")
    rows = [(float(r[el_col]), float(r[ft_col])) for r in lines[header_at + 1:] if len(r) == len(header)]
    end = rows[-1][0]
    return [ft for el, ft in rows if el >= end - window_ms * 1e6]


def main():
    if len(sys.argv) != 3:
        print("usage: mangohud_crosscheck.py <superbench_*.csv> <mangohud log .csv>", file=sys.stderr)
        sys.exit(2)
    meta, sb = superbench_frames(sys.argv[1])
    mh = mangohud_frames(sys.argv[2], float(meta["measured_ms"]))
    sb_avg, sb_p99 = summarize(sb)
    mh_avg, mh_p99 = summarize(mh)
    d_avg = abs(sb_avg - mh_avg) / mh_avg
    d_p99 = abs(sb_p99 - mh_p99) / mh_p99
    d_count = abs(len(sb) - len(mh)) / len(sb)
    print(f"superbench: {len(sb)} frames, avg {sb_avg:.2f} fps, p99 {sb_p99:.3f} ms")
    print(f"mangohud:   {len(mh)} frames, avg {mh_avg:.2f} fps, p99 {mh_p99:.3f} ms")
    print(f"delta:      frames {d_count * 100:.2f}% (max 5%), avg {d_avg * 100:.2f}% (max 1%), p99 {d_p99 * 100:.2f}% (max 5%)")
    ok = d_count <= COUNT_TOL and d_avg <= AVG_TOL and d_p99 <= P99_TOL
    print("ok" if ok else "FAIL")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
