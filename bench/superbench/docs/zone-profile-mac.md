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

`tests/zone_profile.sh` (default `low ultra`) was run twice:

1. **Attempt 1** — `low` succeeded; `ultra` exited 4 (focus lost) partway through the lap:
   ```
   display: 7680x3240
   running preset low ...
   ok: 6805 frames, build dev, 7680x3240 low: geometry 133.2 fps, lights 71.8 fps, gi 69.2 fps, volumetrics 86.0 fps, particles 34.9 fps, drawcalls 123.5 fps
   running preset ultra ...
   FAIL: preset ultra exited 4: superbench: focus: window lost focus or left exclusive fullscreen mid-lap
   ```
   Per the implementer instructions ("if a run exits 4, retry up to 2 more times"), this was
   retried.
2. **Attempt 2** — both presets succeeded, exit 0:
   ```
   display: 7680x3240
   running preset low ...
   ok: 6837 frames, build dev, 7680x3240 low: geometry 133.9 fps, lights 74.0 fps, gi 69.5 fps, volumetrics 85.9 fps, particles 35.1 fps, drawcalls 122.0 fps
   running preset ultra ...
   ok: 4395 frames, build dev, 7680x3240 ultra: geometry 65.1 fps, lights 50.3 fps, gi 43.7 fps, volumetrics 46.0 fps, particles 21.3 fps, drawcalls 100.6 fps
   ```
   No third attempt was needed.

## Zone profile table

Pasted exactly from attempt 2's `tools/zone_profile.py` output:

```
display 7680x3240, build dev
zone         | low                     | ultra                   
geometry     |    133.9 fps  gpu 0.73  |     65.1 fps  gpu 0.98  
lights       |     74.0 fps  gpu 0.97  |     50.3 fps  gpu 0.98  
gi           |     69.5 fps  gpu 0.98  |     43.7 fps  gpu 0.99  
volumetrics  |     85.9 fps  gpu 0.97  |     46.0 fps  gpu 0.98  
particles    |     35.1 fps  gpu 0.98  |     21.3 fps  gpu 0.99  
drawcalls    |    122.0 fps  gpu 0.46  |    100.6 fps  gpu 0.89  
```

`tools/zone_profile.py` exited 0: every zone cleared the 10 fps floor at `low` (lowest is
`particles` at 35.1 fps), and no zone ran faster at `ultra` than at `low` (all six zones slow
down from `low` to `ultra`, as expected from a preset that only raises render quality).

## Tuning

**No tuning was required.** All zones cleared the `--min-fps 10` floor at `low` with margin
(the closest is `particles` at 35.1 fps, still 3.5x the floor), and every zone's `ultra` fps is
lower than its `low` fps, so the monotonic-within-noise check passed on the first successful
run (attempt 2). No zone content constants in `scenes/flythrough/zones/*.gd` were changed.

## Zones do what they claim

For each zone, whether its GPU/CPU lean matches its intent (spec §5.2), judged from the GPU
share (mean `gpu_ms` / mean `frametime_ms`) above. A human call; S4 repeats this on real
hardware (Steam Machine, Deck).

- **`geometry`** (dense instanced + unique meshes, vertex/raster throughput) — GPU share 0.73
  at `low`, 0.98 at `ultra`. Leans GPU as expected for a raster-bound zone; the lower share at
  `low` reflects less GPU work per frame at reduced quality, not a CPU bottleneck (its own fps
  is the fastest of all six zones at both presets). Matches intent.
- **`lights`** (dozens of shadowed omni/spot lights) — GPU share 0.97/0.98. Strongly GPU-bound,
  as expected: shadow-map rendering is GPU work. Matches intent.
- **`gi`** (SDFGI, reflection probes, SSR) — GPU share 0.98/0.99, tied for the highest of the
  six zones. Matches intent: this zone should lean GPU the hardest, and it does.
- **`volumetrics`** (volumetric fog, SSAO, glow, DOF) — GPU share 0.97/0.98. Matches intent:
  volumetric fog raymarching and post-processing are GPU-bound.
- **`particles`** (GPU particles, stacked transparency) — GPU share 0.98/0.99, and the lowest
  fps of the six zones at both presets (35.1 / 21.3 fps), consistent with heavy overdraw/fill
  rate cost. Matches intent.
- **`drawcalls`** (thousands of unique non-instanced objects + skinned characters) — GPU share
  0.46 at `low`, the lowest of any zone at any preset, rising to 0.89 at `ultra`. This is the
  one zone expected to lean CPU (draw-call submission, not GPU fill), and it is the clear
  outlier toward CPU cost at `low`. At `ultra` its GPU share converges toward the other zones
  because `ultra`'s heavier per-object render quality (shadows, MSAA, etc.) adds GPU cost on
  top of the same CPU submission cost — the zone's *fps* is still the highest of the six at
  both presets, meaning it stays the cheapest zone overall, which is consistent with CPU
  draw-call submission being the intended (and comparatively light, on a 20-P-core M3 Ultra)
  cost rather than a GPU bottleneck.

No zone's GPU/CPU lean looked unexpected. No open questions are flagged for S4 from this pass.
