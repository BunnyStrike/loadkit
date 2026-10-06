# superbench fixture provenance

- File: `superbench_20260923T011931Z.csv` — unedited output of `superbench/tests/smoke.sh` case 4.
- Produced: 2026-09-22 on a Mac Studio (Mac15,14, Apple M3 Ultra), macOS 26.6.2 (25G83), Godot 4.7.2.stable.official.ed1daf0bf via MoltenVK.
- Harness commit: `8db0bc9cf` (fix(superbench): harden check_result.py against malformed input, catch focus loss on a minimized window); `build_id` in the file is `dev` (unexported run).
- Scene: S1 placeholder (one zone, `geometry`), preset `low`, resolution = the display's native mode (`7680x3240`).
- `superbench/tools/check_result.py` output: `ok: 1069 frames, build dev, 7680x3240 low: geometry 132.0 fps`.
- GPU timing present: yes — rows with an empty gpu_ms field: 0.
