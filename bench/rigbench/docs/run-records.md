# Run records, suites and soak mode (video pipeline Phase 1)

**Since:** 2026-09-05. Design: `docs/superpowers/specs/2026-09-05-canonical-run-export-design.md`.

Every benchmark run leaves one JSON record behind, including the runs that fail. A suite
runs a whole matrix and writes a run-set manifest. Soak mode logs a thermal/acoustic
timeline for hours with annotations. Nothing is typed except ambient temperature and notes.

## The record

`<records>/<YYYY-MM-DD>/<device_id>/<run_id>.json` — schema `schema/v1/record.schema.json`
(`rigbench.run-record/1`). It is a **derived view of a sealed bundle**: `run_id`, `device.id`,
`os.platform_id`, `bundle_hash`, `config.settings` and `metrics` are copied from the bundle
verbatim. Bundles stay the evidence; nothing is indexed, scored or pushed from a record.

| block | source | notes |
|---|---|---|
| `device` | `device.Detect` + `~/.rigbench/devices.json` | Add `label`, `class`, `display_out`, `storage`, `msrp_usd` to the device's registry entry **once**; absent keys are `null`. `ram_gb` is what the kernel reports (15 on the Steam Machine), not the marketed 16. |
| `os` | `platform.Detect` | `gpu_driver` / `gpu_driver_info` come from `vulkaninfo`; they are provenance, not identity (`platform_id` is unchanged). |
| `runtime.proton` | `compatdata/<appid>/version` | `proton_source: compatdata-version`. **Format not yet confirmed on hardware** — see FINDINGS. `dxvk`/`vkd3d` are `null` (no reliable source). |
| `title.build_id` | `appmanifest_<appid>.acf` (`build_id_source: appmanifest`), Cyberpunk's own summary (`game-reported`), or `--build-id` (`operator`) | The suite passes the appmanifest id automatically. |
| `telemetry` | sampler during a suite cell (`source: sampler`), or MangoHud's per-frame columns for an import (`source: mangohud`) | A channel with no source is `null`. `fan_dba` is `null` until a meter exists. |
| `environment.ambient_c` | `--ambient-c` / one TTY prompt per `suite run` | Also sealed into the manifest. |
| `status` | `ok` / `failed` / `skipped` / `blocked` + `failure_reason` code + `failure_detail` text | A non-ok record has `bundle_hash`, `metrics`, `telemetry` = `null` and the full device/os/runtime block. |

Records diff cleanly: fixed field order, sorted map keys, trailing newline. Two run-sets of the
same suite differ only in the run-set id, timestamps, hashes and measured values (verified on
2026-09-06: 31 record pairs, 0 differences after normalising id + timestamps).

## Commands

```bash
# Backfill records for existing bundles (safe to re-run; rewrites in place)
rigbench record --bundles ~/rigbench-work/bundles --records ~/rigbench-work/runs

# Import a hand-captured MangoHud CSV and get a record too
rigbench import --format mangohud --log capture.csv --workload spider-man-remastered \
  --settings "preset=high,resolution=1440p" --scenario manual-route \
  --records ~/rigbench-work/runs --ambient-c 22

# Any gamerun can emit records per pass
rigbench gamerun --game alien-isolation --ladder plans/alien-isolation-ladder.yaml \
  --records ~/rigbench-work/runs --ambient-c 22 --passes 3     # --passes now applies to every kind

# The whole matrix
rigbench suite cells --suite suites/games-revealed-standard.yaml       # print the expansion
rigbench suite run   --suite suites/games-revealed-standard.yaml --dry-run   # show every gamerun invocation
rigbench suite run   --suite suites/games-revealed-standard.yaml \
  --records ~/rigbench-work/runs --bundles ~/rigbench-work/bundles --store ~/rigbench-work/index.sqlite \
  --ambient-c 22 [--only cyberpunk]
```

`suite run` writes `<records>/<date>/<device>/<runset_id>.runset.json` after **every** cell (a
frozen box still leaves a truthful partial manifest), one `.telemetry.csv` per cell when a hwmon
node exists, and per-cell gamerun status files under `<records>/status/`. Exit code 1 when any
cell failed — the records are still all there.

### Suite file

```yaml
id: games-revealed-standard
version: 1
passes: 3
titles:
  - id: cyberpunk2077            # recipe id
    label: "Cyberpunk 2077"
    tier: A                      # A benchmark/standalone, B fixed route, C compat-only
    presets:  { couch-1080: { resolution: "1920x1080" } }
    variants: { rt-off: { preset: "High" }, rt-low: { preset: "RayTracingLow" } }
  - id: spider-man-remastered
    tier: B
    presets: { couch-1440: { preset: high, resolution: 1440p, upscaling: fsr-quality } }
    flags: ["--curated-is-mine"]   # forwarded to gamerun verbatim
  - id: elden-ring
    tier: C
    compat_only: true              # every cell -> status:blocked, reason compat_only
```

Cell settings = preset ∪ variant (variant wins). Keys are the recipe's own vocabulary. For
benchmark-driven kinds they become a one-rung ladder; for `fixed_route` they become `--settings`.

## Soak mode

```bash
rigbench soak --out ~/rigbench-work/soak-$(date -u +%Y%m%dT%H%M%SZ).csv --interval 1s \
  [--duration 8h] [--wall-url http://<shelly>/rpc/Switch.GetStatus?id=0] \
  [--noise-cmd 'curl -s http://phone:8080/spl']        # any command printing one dBA number
rigbench soak mark --marks <out>.marks "fan audible from the couch"   # from a second shell
rigbench soak annotate --csv <out> --at 2026-09-05T20:14:00Z --event "fan audible"
rigbench soak annotate --csv <out> --at 3600 --event "one hour in"    # elapsed seconds works too
```

CSV: `at,elapsed_s,gpu_power_w,gpu_temp_c,gpu_clock_mhz,gpu_busy_pct,cpu_temp_c,fan_rpm,gpu_fan_rpm,wall_power_w,noise_dba,event`.
Every row is flushed; Ctrl-C ends cleanly. Absent channels are empty cells, never 0; a genuine
idle 0 MHz clock IS written. Sources on the Steam Machine: `amdgpu` (power/temp/clock/busy,
GPU fan), `k10temp` (CPU temp), `steamdeck_hwmon` (system fan). Windows has no hwmon: soak
there needs a source that does not exist yet.

## What Phase 1 deliberately does not do

- No aggregation, variance flags, query or charts (Phase 2/3).
- Does not seal the synthetic runner's warm-up pass; `discarded` in the spec = `cache_warmed:false`.
- `device.id` is the hardware fingerprint, never a slug; the alias/label come from the registry.
