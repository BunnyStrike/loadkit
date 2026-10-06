# superbench contract

This document is **normative**. It is versioned by `schema_version` (currently `1`) in the
result file's meta line. Any change to the fields, exit codes, or file layout described here
bumps `schema_version` and is a breaking change for every reader (rigbench, `tools/check_result.py`,
and any future engine's scene).

Section references of the form §N.N point to the design spec,
docs/superpowers/specs/2026-09-22-superbench-design.md.

## Input

- **`superbench.cfg`** in the install directory, key=value, one per line:
  - `resolution=WIDTHxHEIGHT` (required)
  - `preset=low|medium|high|ultra` (required)
  - Unknown keys are an error (exit 2), not ignored.
- **`--benchmark`** — run warm-up + measured lap, write the result, exit. Without it the app exits 0
  immediately doing nothing (the menu is a consumer-cycle concern).

Blank lines and lines starting with `#` are ignored.

> **Note: invoking a Godot build (added after the final review; §6.1 text above unchanged).**
> - Godot builds of superbench must be invoked as **`-- --benchmark`**, for example
>   `superbench.x86_64 -- --benchmark`. Godot 4 has its own `--benchmark` engine flag, and it
>   consumes it in both editor and exported builds. Only arguments after the `--` separator
>   reach the harness (`OS.get_cmdline_user_args()`).
> - A bare `--benchmark` is therefore swallowed by the engine: the app exits 0 without running
>   and writes nothing. `tests/smoke.sh` case 2b documents this engine behaviour.
> - rigbench's recipe passes `launch_args: ["--", "--benchmark"]`.
> - `--superbench-dir=<dir>` goes after the `--` as well.
> - **Install directory:** the harness looks for `superbench.cfg` in `--superbench-dir` if it is
>   given, and otherwise in the executable's directory. rigbench's `install_dir` must therefore
>   equal the executable's directory.

## Output

On success exactly **one** file is written to the install directory: **`superbench_<ts>.csv`** where
`<ts>` = UTC `YYYYMMDDTHHMMSSZ`. On any failure **no result file is written**.

Line 1 is the meta line:
```
# superbench-meta: {<single-line JSON, §6.3>}
```
Line 2 is the header, then one row per measured frame:
```
frame,t_ms,frametime_ms,gpu_ms,zone
0,16.4,16.4,12.9,geometry
...
```
- `frame` — integer, 0-based within the measured lap.
- `t_ms` — ms since measured-lap start at the end of this frame.
- `frametime_ms` — per §5.6.
- `gpu_ms` — per §5.6; empty field when unavailable.
- `zone` — a zone `id`, or `transition`.

Additional rules:

- The file is written as `<name>.partial` and then renamed, so a reader globbing `superbench_*.csv`
  never sees a half-written file.
- Each row's `frametime_ms` equals its `t_ms` minus the previous row's `t_ms` (frame 0: minus 0),
  within 0.001 ms.
- Numbers use 4 decimals.
- `zone` ids match `^[a-z0-9_]+$`.

## Meta

| Field | Type | Meaning |
|---|---|---|
| `schema_version` | int | `1` |
| `build_id` | string | git short sha of the exported commit |
| `engine_version` | string | e.g. `4.7.2.stable.official.ed1daf0bf` |
| `renderer` | string | rendering method + driver, e.g. `forward_plus/vulkan` |
| `preset` | string | applied preset |
| `resolution_requested` | string | from `superbench.cfg` |
| `resolution_applied` | string | read back from the window/viewport |
| `vsync` | string | read back (must be `disabled`) |
| `max_fps` | int | read back (must be `0`) |
| `fullscreen` | string | read back window mode |
| `adapter` | object | `{name, vendor, api_version}` from `RenderingServer` |
| `zones` | array | `[{id, name, t_start_ms, t_end_ms}]` |
| `warmup_ms` | number | warm-up lap wall time |
| `measured_ms` | number | measured lap wall time |
| `frame_count` | int | rows written |
| `zone_summary` | array | `[{id, frames, avg_fps}]` computed by superbench (for reconciliation, §7.2) |

Additional rules:

- `zone_summary.avg_fps` = `1000 * frames / sum(frametime_ms)` over the zone's rows.
- Every zone has ≥ 1 measured frame.
- `vsync` is one of `disabled|enabled|adaptive|mailbox`.
- `fullscreen` is one of `windowed|minimized|maximized|fullscreen|exclusive_fullscreen`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success; exactly one result file written |
| 1 | Unexpected internal error |
| 2 | Config invalid (missing/unknown key, malformed value) |
| 3 | Resolution not applied (applied ≠ requested) |
| 4 | Not exclusive fullscreen, or window lost focus / was minimized mid-lap |
| 5 | VSync on or a frame cap detected |
| 6 | Warm-up failed or exceeded its time budget |
| 7 | Unsupported renderer/driver (not Forward+ on Vulkan) |

For codes ≥ 1 the reason is printed to **stderr** as one line and no result file is written.

The stderr reason line starts with `superbench: `. The engine may print more lines after it;
readers take the last line with that prefix.

## Display mode

The harness never changes the display mode. Exclusive fullscreen takes the display's current
mode, so the runner must set the display to the requested resolution first (rigbench's existing
`xrandr` guidance). Otherwise the run exits 3.

## Warm-up

- The warm-up lap advances the timeline in fixed 33.333 ms steps per frame, not by wall clock, so
  every pose is rendered at least once however long a shader compile stalls.
- `warmup_ms` is its wall time. The budget is 600 000 ms; over it → exit 6.

## Timing

- `frametime_ms` is the CPU wall-clock interval between consecutive frame ends
  (`RenderingServer.frame_post_draw`).
- `gpu_ms` is the most recent `viewport_get_measured_render_time_gpu` value, which typically
  trails by 1–2 frames. It is empty when the driver reports none.
- A frame is labelled with the zone at the scene time it was rendered for.

## Scene API

What a scene must expose to the harness:

- `get_zones() -> Array` of `{id, name, t_start_ms, t_end_ms}`: half-open `[start, end)`, ordered,
  non-overlapping, inside the lap, and the id is never `transition`.
- `get_lap_ms() -> float`.
- `set_time(t_ms: float)`: the pose is a pure function of `t_ms`.

## Conformance

`tools/check_result.py <file>` must pass on any engine's output.

Readers (`tools/check_result.py` and rigbench's `superbench` import adapter) apply the same
checks: the exact header line (column names and order, no whitespace), `preset` in
`low|medium|high|ultra`, `fullscreen` = `exclusive_fullscreen`, `vsync` = `disabled`,
`max_fps` = `0`, `resolution_applied` = `resolution_requested`, and `measured_ms` equal to the
last row's `t_ms` within 0.001 ms.

**Renderer:** readers are renderer-agnostic and never reject a file for its `renderer`. The
harness itself enforces Forward+ on Vulkan (exit 7 otherwise). rigbench records the renderer
(it is in the sealed meta line) and prints a warning on stderr when it is not
`forward_plus/vulkan`.
