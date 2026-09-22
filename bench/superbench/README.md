# superbench

rig's in-house benchmark: a pinned-engine Godot scene that renders a fixed, deterministic
workload and reports frame timing in a machine-readable format that rigbench can ingest. See
[`CONTRACT.md`](CONTRACT.md) for the normative input/output contract, and the design spec at
`docs/superpowers/specs/2026-09-22-superbench-design.md` for the full rationale.

## Commands

- `tests/run.sh` — headless unit-test gate. Imports the project on first run in a checkout,
  then runs `res://tests/run_tests.gd` and fails on a non-zero exit, a timeout, engine error
  text, or a missing `[RESULT] PASS n/n` sentinel.
- `tests/smoke.sh` — real-window smoke check on the Mac (headless mode cannot verify the
  actual renderer/GPU path).
- `tools/export.sh linux|macos` — builds the pinned export for the given platform.
- `tools/check_result.py` — validates a `superbench_<ts>.csv` result file against the contract.

## Engine pin

Godot **4.7.2** (`4.7.2.stable.official.ed1daf0bf`). The test runner and export script refuse
any other version.
