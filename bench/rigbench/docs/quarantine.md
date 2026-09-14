# Quarantine: excluding a bad capture without touching its bundle

A sealed bundle can be intact and still be bad evidence. `rigbench verify` checks the
seal — that the bytes on disk are exactly the bytes that were captured. It cannot check
whether the *capture itself* was valid: whether two benchmark sessions shared one GPU,
whether the box was under thermal throttle from an unrelated process, whether a human
walked away mid-route. Those are facts about the moment of capture, not about the bundle,
and no cryptographic hash can see them.

Quarantine is where an operator records that fact once it's known, so it stops
contaminating every score computed from that corpus afterward.

## The doctrine

**Quarantine affects interpretation. It never affects existence.**

- `rigbench score`, `rigbench push`, and the `ui` server's `GET /api/score` all filter
  quarantined bundles out of what they aggregate.
- `rigbench index` and `rigbench verify` do not load a quarantine set at all — a
  quarantined bundle still indexes, and it still verifies as intact, because it *is*
  intact. The seal and the validity of the capture are two different claims. Quarantine
  makes the second claim; it has nothing to say about the first.

One consequence follows directly: **un-quarantining is deleting one small YAML file.**
There is no re-index, no re-capture, no re-seal. The bundle was never touched — only the
note next to it changes.

## Where entries live

Entries are one YAML file per bundle hash, named `<hash>.yaml`, inside a `quarantine.d/`
directory. By default that directory sits beside the run index:

```
<dir of --store>/quarantine.d/
```

Override the location with `--quarantine <dir>` on `rigbench score`, `rigbench push`,
and `rigbench ui`. A missing `quarantine.d/` is not an error — most corpora have no
exclusions, and requiring an empty directory to exist would make the common case fail.

## Entry format

Four fields are required: `hash`, `reason`, `recorded`, `by`. The filename must equal
the hash (this catches copy-paste drift: duplicating a file and editing its body but
not its name would otherwise quarantine the wrong bundle). The hash must be the full,
lowercase, 64-character sha256 — never a prefix, because an ambiguous prefix could
exclude the wrong evidence or silently fail to exclude the right one.

```bash
cd ~/rigbench-work && mkdir -p quarantine.d
cat > quarantine.d/5c80c4969b8f916bb40f85f182c075911f18ad8e2ab18caa97a14f0072cbf73f.yaml <<'EOF'
hash: 5c80c4969b8f916bb40f85f182c075911f18ad8e2ab18caa97a14f0072cbf73f
reason: "2026-08-05 15:00-15:09 box collision: two sessions ran alien-isolation on the same GPU"
recorded: "2026-08-05"
by: "operator-console session"
EOF
```

`reason`, `recorded`, and `by` are all required, not just `reason`, because for a
second person reading someone else's quarantine directory those three fields are the
whole basis for judging whether they agree with an exclusion. An anonymous, unexplained
exclusion is not reviewable.

A malformed entry — a bad hash, a missing field, a filename that doesn't match the hash
field — is a hard error that refuses to score at all, rather than being skipped. Skipping
a bad entry would let a contaminated bundle score silently because of a typo; refusing
makes the operator fix the file before anything is computed from the corpus.

## What quarantine does not do: pass identity

Quarantine excludes evidence that is **bad** — a capture that was invalid
for a reason specific to that one bundle (two sessions sharing a GPU, a
box under thermal throttle, a perturbed run). It has nothing to say about
evidence that is **good but incomparable** — a valid, intact 1440p pass and
a valid, intact 4K pass of the same workload on the same device. Averaging
those two together produces a confident-looking number that describes
neither resolution, and quarantine cannot catch it: there is nothing wrong
with either bundle, so there is nothing to write a quarantine entry about.

That is a different mechanism, `settings_key` / population selection,
described in `docs/pass-identity.md`. The two do not substitute for each
other in either direction: on the real device that motivated quarantine,
excluding the six contaminated bundles from a box collision still left
1440p pooled with 4K among what remained — quarantine had already done its
job and the pooling problem was still there. Applying both is normal:
`score`/`push`/`GET /api/score` filter out quarantined bundles first, then
select one comparable population from whatever remains indexed.

## Two layers: local and upstream

There are two sources of exclusions:

- **Local** — an operator's own `quarantine.d/`. Use this for a fact about your own
  hardware or session ("my box collided with another session").
- **Upstream advisories** — exclusions shipped inside the `rigbench` binary itself
  (`internal/quarantine/advisories/`), for a bundle in a published corpus later found
  bad. This is rare, and is never the place to record something specific to one
  operator's box.

A local entry for the same hash replaces an upstream advisory — the operator's record
of their own corpus is the more specific claim. To disagree with an upstream advisory
without deleting it (which you can't — it's embedded in the binary you didn't build),
add a local entry with `unquarantine: true`:

```yaml
hash: <the upstream advisory's hash>
reason: "reviewed the upstream advisory and disagree - this pass is fine on my box"
recorded: "2026-08-08"
by: "operator name"
unquarantine: true
```

`unquarantine: true` only ever removes someone *else's* exclusion (an upstream advisory).
It has no effect on your own local entries — to un-quarantine your own bundle, delete
its entry file instead. This field can suppress; it can never grant an exclusion.

## The pass floor

Two gates limit how few passes an aggregate can be built from:

- **A floor of 2, always, and it cannot be configured away.** `spread()` (the
  consistency figure between passes) returns 0 for fewer than two samples — a
  consistency claim with nothing to be consistent *with* is manufactured, not measured.
  This was seen on real hardware on 2026-08-07: one pass produced
  `n_passes: 1 | spread_pct: 0 | valid: true`, a flawless-looking figure from a single
  measurement. `plan.Load` also rejects `passes: 1` outright for the same reason, so a
  plan can't even ask for a single-pass workload.
- **The plan's `passes:` count, on top of the floor.** If a plan asks for 3 passes and
  quarantine removes one of the captured runs, an aggregate with only 2 remaining passes
  is invalid, not silently downgraded to "scored on fewer passes than planned."

Both gates report *why* an aggregate is invalid, and the two are worded differently on
purpose:

- `"1 of 2 minimum passes: spread is undefined below 2 passes"` — the unconfigurable
  floor.
- `"2 of 3 required passes"` — the plan's count.
- When quarantine removed some of the missing passes, either message gets a
  parenthetical, e.g. `"2 of 3 required passes (1 excluded by quarantine)"` — so
  "you never captured enough" reads differently from "you captured enough, but some
  were excluded." Those are two different operator actions (capture more passes, vs.
  review the exclusion).

## Verified example

There are no bundles checked into this repo, so the output below was produced against a
throwaway sqlite index built for this doc — not hand-written. A small Go program (since
deleted, never committed) used `internal/store` to record four passes of one workload
(`alien-isolation`, device `demo-device`, platform `demo-platform`): three clustered
around 90 fps, and a fourth at 60 fps standing in for a contaminated pass (the same shape
as a real box collision — a second session depressing the FPS one run recorded). The
plan used requires 3 passes with a 5% spread band. The commands below ran against the
real `rigbench` binary built from this branch.

**Before quarantine — all four passes contribute, and the contaminated one blows the
spread band:**

```
$ rigbench score --store index.sqlite --plan plan.yaml \
    --device demo-device --platform demo-platform \
    --baseline demo-device --baseline-platform demo-platform \
    --quarantine quarantine.d
{
  "device_id": "demo-device",
  "platform_id": "demo-platform",
  "baseline_device_id": "demo-device",
  "baseline_platform_id": "demo-platform",
  "aggregates": {
    "alien-isolation": {
      "workload": "alien-isolation",
      "n_passes": 4,
      "fps_avg": 90,
      "fps_1pct_low": 81,
      "pacing_ms": 11.235955056179776,
      "spread_pct": 33.33333333333333,
      "bundle_hashes": [
        "0c2f7aea2a61eb24717fa823da0087ed157c4dec4f6b952a1ead79b61c3f11a6",
        "9569aa0b193cb6d88db930383823e27b6bdbbe6b7d471839a2e7b3ff3fa731d6",
        "4da452abae81dc4352391e064bae5b9fdd977857f63f67a9b551f8ae25b7b5ae",
        "ef8242519ee33f1b691fc0b95f36ab429f0e982115a2a7924a2df673d932bd61"
      ],
      "valid": false,
      "invalid_reason": "spread 33.3% exceeds 5.0% band"
    }
  },
  "axes": { "raster": 0, "pacing": 0, "efficiency": 0 },
  "rig_index": 0,
  "score_model": "rigindex@v0",
  "power_source": "wall"
}
```

**Quarantine the contaminated pass:**

```
$ mkdir -p quarantine.d
$ cat > quarantine.d/ef8242519ee33f1b691fc0b95f36ab429f0e982115a2a7924a2df673d932bd61.yaml <<'EOF'
hash: ef8242519ee33f1b691fc0b95f36ab429f0e982115a2a7924a2df673d932bd61
reason: "demo: simulated box collision - contaminated pass with depressed FPS"
recorded: "2026-08-08"
by: "quarantine doc verification"
EOF
```

**After quarantine — the same command, same corpus, only the entry file added:**

```
$ rigbench score --store index.sqlite --plan plan.yaml \
    --device demo-device --platform demo-platform \
    --baseline demo-device --baseline-platform demo-platform \
    --quarantine quarantine.d
{
  "device_id": "demo-device",
  "platform_id": "demo-platform",
  "baseline_device_id": "demo-device",
  "baseline_platform_id": "demo-platform",
  "aggregates": {
    "alien-isolation": {
      "workload": "alien-isolation",
      "n_passes": 3,
      "fps_avg": 90,
      "fps_1pct_low": 81,
      "pacing_ms": 11.11111111111111,
      "spread_pct": 1.1111111111111112,
      "bundle_hashes": [
        "0c2f7aea2a61eb24717fa823da0087ed157c4dec4f6b952a1ead79b61c3f11a6",
        "9569aa0b193cb6d88db930383823e27b6bdbbe6b7d471839a2e7b3ff3fa731d6",
        "4da452abae81dc4352391e064bae5b9fdd977857f63f67a9b551f8ae25b7b5ae"
      ],
      "excluded": [
        {
          "bundle_hash": "ef8242519ee33f1b691fc0b95f36ab429f0e982115a2a7924a2df673d932bd61",
          "reason": "demo: simulated box collision - contaminated pass with depressed FPS",
          "source": "local"
        }
      ],
      "valid": true
    }
  },
  "axes": { "raster": 100, "pacing": 100, "efficiency": 0 },
  "rig_index": 100.00000000000004,
  "score_model": "rigindex@v0",
  "power_source": "wall"
}
```

The `excluded` block names the bundle that was kept out and why; `bundle_hashes` lists
only the three passes that actually contributed to `fps_avg`/`spread_pct` — "no number
without a bundle hash" holds exactly, so a hash only appears there if it was actually
used. `n_passes` drops from 4 to 3, which still clears this plan's `passes: 3`
requirement, so the aggregate goes from invalid (spread) to valid.

**The `unquarantine: true` override and the malformed-entry refusal were also run
against the real binary during doc verification** (using a temporary upstream advisory
added to `internal/quarantine/advisories/` for the first, and a 6-character hash for the
second — both removed before this branch was committed, since neither is real
production data). The upstream-advisory case excluded a hash with `"source": "upstream"`
until a local entry carrying `unquarantine: true` for that same hash was added, at which
point the aggregate went back to including all four passes (and the same 33.3%-spread
`invalid` result as the "before" example above, since removing an exclusion is not the
same as removing the contamination it was covering). The malformed-entry case produced
this real error and a non-zero exit, before any score was computed:

```
rigbench: quarantine quarantine-bad.d/ef8242.yaml: hash "ef8242" is not 64 lowercase
hex characters; full bundle hashes only, prefixes are never matched
```

**Not verified in this doc:** `rigbench push` and `GET /api/score` apply the same
`Aggregate_` filtering shown above (see `cmd/rigbench/push.go`'s `filterQuarantined`
and `internal/uiserver/runs.go`'s `quarantineDir`), but this doc only ran the `score`
subcommand against the scratch corpus — their output was not separately captured here.
