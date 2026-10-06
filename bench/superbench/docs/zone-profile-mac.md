# Mac zone-profile sanity (S3 Task 10)

Spec §9 S3's relative zone-profile sanity check, run on the development Mac via
`tests/zone_profile.sh`. This is relative sanity only — no zone pegged at a cap or
collapsed into single digits, and no zone gets meaningfully faster at a higher preset.
Absolute tuning to spec §5.7's targets is S4's job, on the Steam Machine and Deck.

## Machine

- Date: 2026-09-23
- Model: Mac Studio (Mac15,14)
- Chip: Apple M3 Ultra, 28 cores (20 performance + 8 efficiency), 60-core GPU
- Display resolution: 7680x3240
- Build: `dev` (unexported; the harness's `dev` build_id for a run not from `tools/export.sh`)
- Engine: `4.7.2.stable.official.ed1daf0bf`

## Run log

Re-run on 2026-09-23 after the final-review fixes (gi orbs out of SDFGI and the probe, F1;
geometry field tiled into 11x11 MultiMesh tiles, M4). `SUPERBENCH_KEEP=<dir>
tests/zone_profile.sh` (default `low ultra`), one attempt, exit 0:

```
display: 7680x3240
running preset low ...
ok: 6924 frames, build dev, 7680x3240 low: geometry 137.7 fps, lights 72.2 fps, gi 69.2 fps, volumetrics 87.2 fps, particles 37.5 fps, drawcalls 122.6 fps
running preset ultra ...
ok: 4756 frames, build dev, 7680x3240 ultra: geometry 91.6 fps, lights 50.6 fps, gi 44.0 fps, volumetrics 46.4 fps, particles 21.5 fps, drawcalls 100.7 fps
```

The pre-fix run (Task 10, commit d8bce88) needed two attempts (the first `ultra` run exited 4,
focus lost). It measured geometry at 133.9 / 65.1 fps (low / ultra); the tiled field now culls
and engages LOD, so geometry at `ultra` rose to 91.6 fps. The other zones moved by at most 6.8%
(`particles` at `low`, 35.1 → 37.5 fps).

**After the lights shadow-atlas fix** (commit 7dae931: the `lights` zone re-allocates the
positional shadow atlas on every activation, so the measured lap is repeatable). This was
re-checked with two more runs, both exit 0. The fix did not change the steady-state cost
materially. The `lights` median frametime / median GPU time was:

| run | `low` | `ultra` |
|---|---|---|
| before the fix | 13.73 / 13.22 ms | 19.79 / 19.48 ms |
| after the fix, run 1 | 13.67 / 13.19 ms | 20.36 / 18.99 ms |
| after the fix, run 2 | 14.03 / 13.45 ms | 19.19 / 18.84 ms |

The frame that re-allocates the atlas (the `lights` activation, mid-transition) cost:

| run | `low` | `ultra` |
|---|---|---|
| before the fix | 13.7-32.0 ms | 6.6-7.2 ms |
| after the fix | 25.7-36.3 ms | 6.6-19.6 ms |

- These are within the spread that activation frames already had.
- Background system load (a busy `fileproviderd`) caused CPU-side stalls of 250-340 ms during those two runs. The stalls had GPU time near normal and hit every zone, so their average-fps figures swung by up to ±20% (e.g. `lights` at `ultra`: 41.3 fps in run 1, 50.3 fps in run 2).
- The table below and the F3 numbers are therefore kept from the clean run above.

## Zone profile table

Pasted exactly from the re-run's `tools/zone_profile.py` output:

```
display 7680x3240, build dev
zone         | low                     | ultra                   
geometry     |    137.7 fps  gpu 0.46  |     91.6 fps  gpu 0.96  
lights       |     72.2 fps  gpu 0.97  |     50.6 fps  gpu 0.98  
gi           |     69.2 fps  gpu 0.97  |     44.0 fps  gpu 0.99  
volumetrics  |     87.2 fps  gpu 0.97  |     46.4 fps  gpu 0.98  
particles    |     37.5 fps  gpu 0.97  |     21.5 fps  gpu 0.99  
drawcalls    |    122.6 fps  gpu 0.46  |    100.7 fps  gpu 0.88  
```

`tools/zone_profile.py` exited 0: every zone cleared the 10 fps floor at `low` (lowest is
`particles` at 37.5 fps), and no zone ran faster at `ultra` than at `low`.

## Tuning

**No tuning was required.** All zones cleared the `--min-fps 10` floor at `low` with margin
(the closest is `particles` at 37.5 fps, 3.75x the floor), and every zone is slower at `ultra`
than at `low`. No zone content constants in `scenes/flythrough/zones/*.gd` were changed.

## Zones do what they claim

For each zone, whether its GPU/CPU lean matches its intent (spec §5.2), judged from the GPU
share (mean `gpu_ms` / mean `frametime_ms`) above. A human call; S4 repeats this on real
hardware (Steam Machine, Deck).

- **`geometry`** (dense instanced + unique meshes, vertex/raster throughput) — GPU share 0.46
  at `low`, 0.96 at `ultra`; the fastest zone at `low` (137.7 fps). At `ultra` it is
  GPU-bound as intended. At `low`, where the LOD threshold is coarsest and there is no MSAA, it
  leans CPU (see the open questions).
- **`lights`** (dozens of shadowed omni/spot lights) — GPU share 0.97/0.98. Strongly GPU-bound,
  as expected: shadow-map rendering is GPU work. Matches intent.
- **`gi`** (SDFGI, reflection probes, SSR) — GPU share 0.97/0.99. Matches intent: GPU-bound.
- **`volumetrics`** (volumetric fog, SSAO, glow, DOF) — GPU share 0.97/0.98. Matches intent:
  volumetric fog raymarching and post-processing are GPU-bound.
- **`particles`** (GPU particles, stacked transparency) — GPU share 0.97/0.99, and the lowest
  fps of the six zones at both presets (37.5 / 21.5 fps), consistent with heavy overdraw/fill
  rate cost. Matches intent.
- **`drawcalls`** (thousands of unique non-instanced objects + skinned characters) — GPU share
  0.46 at `low`, rising to 0.88 at `ultra`. At `low` it leans CPU (draw-call submission), as
  intended. It is **not** the fastest zone at `low` (geometry is, 137.7 vs 122.6 fps); it is
  the fastest at `ultra` (100.7 fps). At `ultra` its GPU share of 0.88 means it has become
  largely GPU-bound, so it no longer isolates CPU submission there (see the open questions).

## Open S4 questions

- **`drawcalls` is largely GPU-bound at `ultra`** (GPU share 0.88 here; 0.89 in the pre-fix
  run). A CPU-submission zone that turns GPU-bound at the top preset measures the GPU there, not
  submission. S4 should check this on the Steam Machine and Deck, and decide whether the zone's
  per-object render cost at `ultra` (shadows, MSAA) needs to come down.
- **`geometry` leans CPU at `low`** (GPU share 0.46 after tiling; 0.73 before). At `low` the
  coarse LOD leaves little GPU work per frame, so per-tile culling and submission show. S4
  should check whether the zone still stresses vertex/raster throughput at `low` on the target
  hardware.
- **Transition frames carry one-off activation work into the headline** (final-review F3,
  measured here, harness unchanged). Each zone switch lands in a single transition frame:
  particle restart with a 4 s preprocess, a probe render, SDFGI and fog buffers, and visibility
  across about 3k nodes. That happens six times per lap, and transition frames count toward the
  headline p99 and lows. From this run's result files:

  | preset | largest `transition` frametime | median frametime (all frames) | ratio | headline p99 |
  |---|---|---|---|---|
  | `low` | 82.5 ms | 11.40 ms | 7.2x | 31.1 ms |
  | `ultra` | 115.5 ms | 10.97 ms | 10.5x | 47.5 ms |

  In both presets the largest transition frames fall in the transition into `particles`,
  about 0.65-0.8 s after the switch (t ≈ 51.4-51.5 s; the zone starts at 51.5 s). The frames
  on the switch itself cost at most 32.0 ms (`low`, into `lights`) and 25.8 ms (`ultra`,
  into `volumetrics`). Whether transition frames should stay in the headline, or activation
  work should move out of the measured lap, is an operator decision for S4.

## S4 switch-cost change (2026-09-23)

The operator's S4 decision was to cut switch cost by making activation cheaper and moving its
one-off work into the lead-in before the camera arrives, rather than excluding switch frames
from the headline. Three changes (`superbench/scenes/flythrough/layout.gd`,
`superbench/scenes/flythrough/zones/zone_particles.gd`):

1. **Switch at the transition start, not the midpoint** (`layout.gd`, `active_index`): the
   active zone now changes at `t_start_ms - TRANSITION_MS` instead of
   `t_start_ms - TRANSITION_MS / 2.0`. A switch's one-off cost now lands on a transition frame
   while the camera is still leaving the previous zone, and the new zone gets the full 1.5 s
   transition to settle (SDFGI, fog history, particle fill) before its statistics begin.
2. **Cheaper particle preprocess** (`zone_particles.gd`): each emitter's `preprocess` dropped
   from `LIFETIME` (4.0 s) to a new `PREPROCESS` constant (2.5 s). Combined with the 1.5 s of
   real simulation the zone now gets before its statistics begin (change 1), a restarted
   emitter still reaches one full 4 s lifetime by zone start, at about 60% of the old
   preprocess cost.
3. **Staggered emitter restarts** (`zone_particles.gd`): `activated()` no longer restarts all
   six emitters in the same frame; it queues them, and `set_time()` restarts at most one
   emitter per call. The six restarts are spread across the six frames after activation
   instead of landing on a single frame.

**Before (S3 Mac numbers, already recorded above):** worst transition frame 82.5 ms at `low`
(7.2x the lap's median frametime), 115.5 ms at `ultra` (10.5x), both in the switch into
`particles`.

**After:** not measured on the Mac for this change — the Mac was in active use during this
task, so `tests/zone_profile.sh` (which needs exclusive fullscreen focus) could not complete;
every attempt exited 4 (focus lost). The unit gate (`tests/run.sh`, 326/326) and
`tests/pixel_determinism.sh` (all four presets, cold and lap; every line `ok`, gi the only
`ok~`) both pass with the change in place. The "after" hitch numbers, and acceptance against
the ≤ 3x median criterion, are measured on the Steam Machine in S4a Task 5.
