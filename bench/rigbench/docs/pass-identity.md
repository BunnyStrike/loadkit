# Pass identity: not every valid pass belongs in the same average

A pass can be perfectly valid evidence and still be the wrong thing to average
with another perfectly valid pass. A 4K run and a 1440p run of the same
workload on the same device are both real, both sealed, both trustworthy —
and averaging their FPS together produces a number that describes neither
resolution. `rigbench score`, `rigbench push`, and the `ui` server's
`GET /api/score` refuse to do that silently. This document describes the
mechanism that stops it, and the one time it doesn't apply (see "How this
differs from quarantine" below).

## What a population is

A **population** is the set of passes that share:

- every key/value pair in `Settings` (resolution, preset, upscaler, ...),
- `cache_warmed`,
- `primed`.

Two passes in the same population are comparable: it is legitimate to average
their FPS, take their spread, and call the result one measurement. Two passes
in different populations are not, even if they ran the identical workload on
the identical device.

Internally this is a `settings_key` column on the `runs` table — canonical
JSON built from those three inputs (`internal/store/key.go`, `SettingsKey`).
It is computed once, at record time, from the manifest already being stored,
so scoring an existing corpus after upgrading needs no re-capture and no
re-seal: the migration in `internal/store/migrate.go` backfills `settings_key`
for every row already indexed, from the `manifest_json` already sitting in
that row.

## Why `cache_warmed` and `primed` are identity, not just validity gates

Both fields already gated whether a pass counted as *valid* before this
change — that part is unchanged, and lives in `score.Aggregate_`. What's new
is that they also gate whether a pass counts as *comparable*, and that is a
separate claim from validity:

- A **cold** pass under-reports: the first run against an unwarmed shader
  cache measures the warm-up cost as well as the workload, so its FPS is
  lower than a warm pass of the *same settings* for a reason that has nothing
  to do with those settings.
- An **unprimed** pass has unverified settings: `primed` means the run
  confirmed the settings it recorded were actually the settings the game was
  running under, not just the settings rigbench asked for. An unprimed pass
  is a claim, not a confirmed fact, about what it measured.

Neither is comparable with its opposite — a cold pass and a warm pass of the
same resolution are not measuring the same thing, so they must not be able to
share a population.

This is not a hypothetical failure mode, and the two source comments below
describe different slices of the same real corpus — cited separately here so
each number is attributed to what it actually says, rather than blurred into
one anecdote.

`internal/store/store.go` (`SelectRuns`'s doc comment) describes the whole
corpus that motivated this change: 21 passes across two resolutions and two
cache states, at 90.87% spread, with three verified 0.21%-spread passes
drowned inside it. That is the pooling failure `settings_key` as a whole
exists to fix — three resolution/cache-state combinations (1440p cold, 4K
cold, 4K warm) that a device+workload query used to return as one undivided
21-pass blob.

`internal/store/key.go` (`SettingsKey`'s doc comment) narrows to a smaller
claim, specifically about why `cache_warmed` has to be part of the key and
not just a validity filter: of those 21 passes, 15 shared one 4K resolution
setting — 9 warm and 6 cold. A key built from `Settings` alone would still
pool all 15 of those, the aggregate would still be invalid because of the 6
cold ones, and the good passes among the 9 warm ones would still be drowned
— keying on resolution *alone* cannot separate this corpus, because both
cache states share a resolution.

The "three verified 0.21%-spread passes" `store.go` mentions are a subset of
those 9 warm 4K passes, not a separate figure: a single clean 3-pass run that
scored `valid: true` on its own, but was drowned into an invalid 90.87%
spread once pooled with the other 18 passes (the remaining 6 warm 4K passes,
plus the 6 cold 4K and 6 cold 1440p passes) — exactly the number this whole
change exists to stop publishing.

## The refusal

If a workload's corpus for the requested device/platform spans more than one
population, `store.SelectRuns` does not guess. It returns
`AmbiguousPopulationError`, which lists every candidate population and its
pass count, so the operator can see what differs and choose:

```
rigbench: workload alien-isolation has 2 comparable populations; name one in the plan:
  resolution=2560x1440  cache_warmed=true  primed=true  3 passes
  resolution=3840x2160  cache_warmed=true  primed=true  3 passes
```

(Real output — see "Verification" below for exactly how this was produced.)

If instead the filter matches *nothing*, `store.SelectRuns` returns
`NoPopulationError`, which lists what populations *do* exist for that
workload — "no runs at all" and "runs exist, but none match your filter" are
different problems needing different fixes, and the error tells you which one
you have.

**What to do about it:** add a `settings:` (and, if needed, `cache_warmed:`
/ `primed:`) constraint to the plan's workload entry, naming the population
you mean. See the plan format below.

Each caller of `SelectRuns` reacts to ambiguity differently, because they
have different obligations:

- **`rigbench score`** treats it as fatal. `score` produces exactly one
  profile spanning every workload; there is no honest partial profile to
  hand back if one workload's population was never chosen.
- **`rigbench push`** treats it as a per-workload skip: it warns, skips that
  workload, and keeps publishing every workload that *is* unambiguous. If the
  *baseline* profile itself is ambiguous, `push` omits `rig_index` from the
  payload (rather than fabricating or arbitrarily picking one) and warns,
  while still publishing the per-workload figures that don't depend on it.
- **`GET /api/score`** answers `409 Conflict` with the same candidate list
  `AmbiguousPopulationError.Error()` produces — a well-formed request whose
  answer depends on something the caller didn't say.

## The plan format

A plan's `workloads:` entries may be a bare string (matches any population —
refuses if the corpus has more than one) or a mapping naming constraints:

```yaml
name: tier0
tier: "0"
passes: 3
max_spread_pct: 5
workloads:
  # Bare form: fine when the corpus has only one population for this
  # workload. Refuses with AmbiguousPopulationError the moment it doesn't.
  - blender-monster

  # Mapping form: pins the population explicitly. Settings is a SUBSET
  # match — only the keys you name constrain anything, so you don't have to
  # pin every setting the run recorded, only the ones that actually vary.
  - id: alien-isolation
    settings:
      resolution: "3840x2160"
    cache_warmed: true
    primed: true
```

`cache_warmed:` and `primed:` are optional pointers in the plan schema:
omitting one leaves that dimension unconstrained, and if the corpus varies
along it, the request refuses rather than silently picking a value. Both
forms are permanent, not a migration step — most plans (`plans/tier0.yaml`,
for instance) name synthetic workloads that have nothing to constrain, and
forcing them into the mapping form would be pure noise.

## Values are literal

`resolution: "4k"` and `resolution: "3840x2160"` are **different
populations**, deliberately. Nothing in `SettingsKey` normalizes or infers
equivalence between setting values — a value is compared exactly as written.
This is intentional, not an oversight: inventing an equivalence table here is
exactly how a wrong number gets published (a "4k" run merged with a
"3840x2160" run on the strength of an assumption nobody checked at capture
time). Display-tier normalization (mapping raw settings to couchrig's
1080p/1440p/4k tiers) is a separate, later concern that `push` applies at
publish time — it never feeds back into which passes are considered
comparable.

Operators writing recipes and settings ladders should therefore use one
consistent literal value for a given resolution across every run they intend
to compare — this is a capture-time discipline, not something `rigbench`
can fix after the fact.

## Identical-condition runs on different days DO pool

`settings_key` is derived only from `Settings`, `cache_warmed`, and `primed`
— it does not include `started_at` or `run_id`. Two passes captured on
different days, with the same settings and the same warm/primed state, land
in the same population and are averaged together exactly as if they'd been
captured back to back.

This is correct, not an oversight: comparability is about *what was
measured*, not *when*. A 4K pass captured last Tuesday and a 4K pass
captured today, both warm, both primed, are measuring the same thing under
the same conditions — the calendar date is not part of that claim. (If a
specific day's pass turns out to be bad evidence — a perturbed run, a box
collision — that's a job for quarantine, not for pass identity: see below.)

## How this differs from quarantine

Operators will conflate these two mechanisms because both of them cause
`score`/`push`/`/api/score` to use fewer passes than are indexed. They are
not the same thing, and neither substitutes for the other:

| | Quarantine (`docs/quarantine.md`) | Pass identity (this document) |
|---|---|---|
| What it excludes | Evidence that is **bad** | Nothing — it separates evidence that is **good** |
| The claim being made | "This specific capture was invalid" (box collision, thermal throttle, a perturbed run) | "These captures are not measuring the same thing" (different resolution, different warm/primed state) |
| Mechanism | An operator-authored YAML file naming one bundle hash | A derived key (`settings_key`) computed automatically from every run's own manifest |
| Where it lives | `quarantine.d/*.yaml`, beside the store | `settings_key` column, inside the store |
| Undoing it | Delete the YAML file | Add a `settings:` constraint that selects the population you mean |

Concretely: **excluding the six contaminated bundles from a box collision
still leaves 1440p pooled with 4K.** Quarantine only ever removes rows;
nothing about removing bad rows tells the remaining good rows apart from each
other. And conversely, naming a `settings:` constraint to separate 1440p
from 4K does nothing to catch a run that was captured validly-configured but
whose *capture* was compromised — a perturbed run at the correct resolution
with the correct warm/primed state is still a population of one comparable
group, and pass identity has no opinion on whether that group's evidence is
trustworthy. That's quarantine's job.

The two mechanisms compose, but not as two independent filters over the same
list — the order is fixed, and it matters. `profile.Build` calls
`store.SelectRuns` first, which has no quarantine knowledge at all:
`PopulationsFor`'s query groups every indexed row for that
device/platform/workload by `settings_key`, regardless of whether any of
those rows are quarantined, and the ambiguity check runs over that full,
unfiltered count. Only once `SelectRuns` has settled on a single population
(or refused) do that population's rows reach `score.Aggregate_`, which is
where quarantine's row filter is actually applied (see `docs/quarantine.md`).

**This means quarantining does not make a population disappear from the
ambiguity check.** If a workload's corpus spans three populations and every
bundle in one of them gets quarantined, that population still counts as a
candidate as far as `SelectRuns` is concerned — quarantine removes rows from
what an *already-chosen* population aggregates, not from the set of
populations `SelectRuns` is choosing between. An operator who quarantines all
six contaminated bundles of a three-population corpus, expecting the
ambiguity refusal to clear because "only two real populations are left," will
find `score` still refuses: `SelectRuns` still sees three, and choosing among
them still requires a `settings:` constraint, exactly as if nothing had been
quarantined.

## Verification

The commands below ran against the real `rigbench` binary built from this
branch. There are no bundles checked into this repo, so a throwaway Go
program (`cmd/scratchcorpus`, deleted before this branch was committed —
never part of the build) used `internal/store` directly to record six runs of
one workload (`alien-isolation`, device `demo-device`, platform
`demo-platform`) into a scratch sqlite index: three passes at
`resolution: 3840x2160` (captured on three different simulated days —
2026-08-01, 2026-08-05, 2026-08-09 — to also exercise the "different days DO
pool" claim above) and three at `resolution: 2560x1440` (same day), all
`primed: true` / `cache_warmed: true`.

**First: a bare-string plan (`plan-bare.yaml`), which names the workload but
nothing else:**

```yaml
name: demo-bare
tier: "0"
passes: 3
max_spread_pct: 5
workloads:
  - alien-isolation
```

```
$ rigbench score --store pass-identity-demo.sqlite --plan plan-bare.yaml \
    --device demo-device --platform demo-platform \
    --baseline demo-device --baseline-platform demo-platform
rigbench: workload alien-isolation has 2 comparable populations; name one in the plan:
  resolution=2560x1440  cache_warmed=true  primed=true  3 passes
  resolution=3840x2160  cache_warmed=true  primed=true  3 passes
```

Exit code 1. This is the actual refusal, not an invented sample.

**Second: a constrained plan (`plan-constrained.yaml`), naming the 4K
population:**

```yaml
name: demo-constrained
tier: "0"
passes: 3
max_spread_pct: 5
workloads:
  - id: alien-isolation
    settings:
      resolution: "3840x2160"
```

```
$ rigbench score --store pass-identity-demo.sqlite --plan plan-constrained.yaml \
    --device demo-device --platform demo-platform \
    --baseline demo-device --baseline-platform demo-platform
{
  "device_id": "demo-device",
  "platform_id": "demo-platform",
  "baseline_device_id": "demo-device",
  "baseline_platform_id": "demo-platform",
  "aggregates": {
    "alien-isolation": {
      "workload": "alien-isolation",
      "n_passes": 3,
      "fps_avg": 60,
      "fps_1pct_low": 54,
      "pacing_ms": 16.666666666666668,
      "spread_pct": 1.0000000000000024,
      "bundle_hashes": [
        "4k000000000000000000000000000000000000000000000000000000000001",
        "4k000000000000000000000000000000000000000000000000000000000002",
        "4k000000000000000000000000000000000000000000000000000000000003"
      ],
      "valid": true
    }
  },
  "axes": {
    "raster": 100,
    "pacing": 100,
    "efficiency": 0
  },
  "rig_index": 100.00000000000004,
  "score_model": "rigindex@v0",
  "power_source": ""
}
```

Exit code 0. `n_passes: 3` and the three `4k...` bundle hashes confirm only
the 3840x2160 population was scored — the 1440p passes and the ambiguity
between them are gone the moment the plan names which population it means.
`n_passes: 3` here also confirms the different-days claim above: those three
passes were recorded with `started_at` values three simulated calendar days
apart and still pooled into one population, because `settings_key` does not
depend on `started_at`.

**Not verified in this document:** `rigbench push`'s per-workload skip
behavior, its `rig_index`-omission-on-ambiguous-baseline behavior, and
`GET /api/score`'s `409` response were not exercised against this scratch
corpus — only `rigbench score` was actually run. Their behavior is described
above from reading `cmd/rigbench/push.go` and `internal/uiserver/runs.go`
directly, not from captured command output. If precise wording of a push
warning or an `/api/score` 409 body matters for your use, read those two
files rather than trusting this document's paraphrase of them.
