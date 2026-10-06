# superbench

rig's in-house benchmark: a pinned-engine Godot scene that renders a fixed, deterministic
workload and reports frame timing in a machine-readable format that rigbench can ingest. See
[`CONTRACT.md`](CONTRACT.md) for the normative input/output contract, and the design spec at
`docs/superpowers/specs/2026-09-22-superbench-design.md` for the full rationale.

## Zones

One 76.5 s lap visits six zones in fixed order, each 11 s with a 1.5 s transition before,
between and after them (transition frames are excluded from zone statistics). All content is
built once in `_ready()`, from a fixed seed; only visibility toggles per zone afterwards, and
presets scale render quality only — content is identical across presets (spec §5.2, §5.4).

| id | name | what it stresses |
|---|---|---|
| `geometry` | Geometry | dense instanced + unique meshes, high triangle counts, LOD |
| `lights` | Lights | dozens of dynamic omni/spot lights, all casting shadows |
| `gi` | Global illumination | SDFGI, reflection probes, SSR |
| `volumetrics` | Volumetrics | volumetric fog, SSAO, glow, DOF |
| `particles` | Particles | GPU particles, stacked transparency |
| `drawcalls` | Draw calls | thousands of unique non-instanced objects + animated skinned characters |

## Commands

- `tests/run.sh` — headless unit-test gate. Imports the project on first run in a checkout,
  then runs `res://tests/run_tests.gd` and fails on a non-zero exit, a timeout, engine error
  text, or a missing `[RESULT] PASS n/n` sentinel.
- `tests/smoke.sh` — real-window smoke check on the Mac (headless mode cannot verify the
  actual renderer/GPU path). **Needs the real display**; cases 3-5 take over the screen in
  exclusive fullscreen for about 2 minutes (case 4 runs the full harness at `low`: a
  fixed-step warm-up lap, about 30 s on the dev Mac, then the 76.5 s measured lap).
- `tests/pixel_determinism.sh [preset...]` — spec §8.2's same-machine pixel check: renders
  every zone's frame twice per preset and requires byte-identical PNGs, with one exception —
  the `gi` zone (SDFGI) allows a max channel difference of 2/255 on at most 15% of its pixels,
  since its GPU light accumulation is not bit-exact run to run. Every other zone must stay
  byte-identical. It also renders each preset after a warm-up-style lap (`--after-lap`),
  because the harness measures every zone on its second activation: those `lap` lines compare
  against the cold run, except `volumetrics`, which compares two after-lap runs — its fog's
  temporal history carries over from the previous activation, so it differs from a cold start
  but is repeatable lap to lap. **Needs the real display**, though only small
  (non-fullscreen) windows.
- `tests/zone_profile.sh [preset...]` — spec §9 S3's relative zone-profile sanity: runs the
  real harness once per preset (default `low ultra`) in exclusive fullscreen, then prints each
  zone's average fps and GPU share via `tools/zone_profile.py`. **Needs the real display**;
  each preset takes over the screen for a few minutes. See `docs/zone-profile-mac.md` for the
  recorded Mac results.
- `tools/export.sh linux|macos` — builds the pinned export for the given platform.
- `tools/check_result.py` — validates a `superbench_<ts>.csv` result file against the contract.
- `tools/zone_profile.py [--min-fps N] <result.csv>...` — per-zone fps/GPU-share table across
  presets (lowest first), and the S3 sanity checks (every zone above the fps floor at the
  lowest preset; no zone gets meaningfully faster at a higher preset).

## Engine pin

Godot **4.7.2** (`4.7.2.stable.official.ed1daf0bf`). The test runner and export script refuse
any other version.

## Export

`tools/export.sh linux|macos` produces a pinned, headless export using `export_presets.cfg`:

- `tools/export.sh linux` → `build/linux/superbench.x86_64` (ELF, x86_64), with
  `superbench.cfg.template` copied alongside.
- `tools/export.sh macos` → `build/macos/superbench.zip` (an unsigned/ad-hoc `superbench.app`
  bundle; notarization is never enabled).

The build ID stamped into every export is `git rev-parse --short=7 HEAD` of the commit being
exported, so the script refuses to run against a dirty `superbench/` tree — a build ID that
doesn't identify its content is worthless as evidence. Commit first, then export from that
clean commit. Both exports embed `res://build_id.txt` and `res://harness/presets.cfg`; a
benchmark run reports that build ID in its result meta line (dev/unexported runs report
`build_id = "dev"`).

Linux exports require the `linux_release.x86_64` and `linux_debug.x86_64` export templates for
4.7.2.stable in `~/Library/Application Support/Godot/export_templates/4.7.2.stable/`, next to
`macos.zip`. Downloading and verifying those templates is a one-time, human-approved step (see
the task history); `tools/export.sh` itself never downloads anything.
