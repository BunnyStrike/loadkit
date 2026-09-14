# The shortest path to a real Loadkit benchmark: alien-isolation

**Created:** 2026-08-05. Living doc — update the status column as steps land.

## Why alien-isolation, not Cyberpunk

`alien-isolation` is `kind: standalone_benchmark`: a launch flag (`-benchmark
-engine_settings=BENCHMARK.TXT`), the game benchmarks itself and exits, and rigbench reads its native
CSV. **No route, no menu navigation, no gamepad input, no screendetect signatures.**

That matters because it means **none of the `expect:` checkpoint work is on this path.** Two on-device
sessions were spent trying to author Cyberpunk checkpoint signatures — the hardest possible case:
route-driven, build-pinned, and with a main menu that renders no focus highlight at all, so the focus a
route depends on is not even observable. Cyberpunk is worth doing eventually; it is the wrong thing to
prove the chain with.

Everything downstream of the capture — sealing, hashing, scoring, the Loadkit UI — is identical for both
games. So prove it with the game that has no navigation.

## The chain, and where it is blocked

| # | Step | Needs | Status |
|---|---|---|---|
| 1 | `gamerun --game alien-isolation` produces a sealed bundle from the CLI on current `main` | the box | ✅ **DONE 2026-08-05 — 3 bundles, verified** |
| 2 | Author one `benchmark-targets` row for alien-isolation | catalog admin | blocked on 3 |
| 3 | Generate + apply the catalog migration | Docker (daemon down) + a scratch DB at prod's migration state | **blocked** |
| 4 | Deploy `loadkit-catalog` so `/api/v1/benchmark-targets` stops 404ing | merge `lane/loadkit-bench` + `pnpm ship` | operator decision |
| 5 | Publish a runner-release row: version + per-arch url + **real sha256** | the binary is uploaded (below); the row needs the catalog | binary **DONE**, row blocked on 3–4 |
| 6 | Build the Loadkit AppImage | Docker (daemon down) | **blocked** |
| 7 | Run it from the Loadkit UI on the Steam Machine | 1–6 | — |

Verified 2026-08-05: Docker daemon is not running; `https://api.getloadkit.com/api/v1/catalog` → 200 but
`/api/v1/benchmark-targets` → **404** (branch not deployed); no AppImage has ever been built.

**Step 7 also discharges the quit-guard hardware check** that the Layer 1 final review named as the
first thing to confirm on hardware — `destroyWindow()` was triggering Electron's `window-all-closed`
handler and quitting the app mid-run, so no UI-triggered run had ever completed its designed sequence.
The fix is verified only against a *model* of Electron's lifecycle, and the `index.ts` wiring has no
test at all.

## Step 1 — PROVEN 2026-08-05

Three passes, fully unattended, every one sealing. Full cycle per pass:
`pass_started → launch → capture_window → pass_imported → bundle_sealed`, 2m23s apart.

```
p1  7e87000d3b5225981bac161b4499dd3b2113c44f52f926699b106f87d9d32e5c
p2  737ac3bf9354750f1e4903808bcc1076b3f0ed3ff5b1c896afc64efd200aae0f
p3  d2f69fc32352aef179faf8e58e6b13d5ce380b1329fb51feaafcc592d0527738
```

`resolution 3840x2160`, `capture_source benchmark` (the game's own writer — the strongest evidence
class). `verify` returns `intact` / exit 0. **Tamper-tested:** editing one manifest field yields
`bundle hash mismatch` / exit 1, so the seal is real, not decorative.

**Aggregate is correctly marked INVALID** — cold shader cache, `--cache-warmed` false. These bundles
prove the pipeline, not a publishable number. A publishable one needs a discarded warm-up pass first.

### Three attempts, three genuinely different causes

| # | Outcome | Cause |
|---|---|---|
| 1 | interrupted mid-pass-3 | the box dropped off the network — **no sleep inhibitor** |
| 2 | **refused to seal** | provenance gate: game ran 4K, ladder asked 1440p |
| 3 | ✅ 3 sealed bundles | 4K ladder matched reality |

**Attempt 2 is the one to remember.** The import gate compared the game's OWN result file against what
the rung asked for, found `3840x2160` vs `2560x1440`, and refused:

> *"the game's own result file disagrees with the settings we wrote. Refusing to seal a bundle labelled
> 2560x1440."*

The mislabelling was caused by setting `GameResolutionGlobal=3840x2160` (which removed gamescope's
clamp). **Without that gate, attempt 1's 87.9 fps would have been sealed and published as a 1440p
number.** It is a 4K number. This is the "a mislabelled number is worse than no number" rule catching a
real mistake on real hardware.

### Two operational fixes that made it work

- **Inhibit sleep for the run — no root needed.** Wrap the runner:
  `systemd-inhibit --what=idle:sleep:handle-lid-switch --why="rigbench" --mode=block <rigbench …>`.
  Without it the box suspends mid-run and the run dies by signal (`error: run terminated by
  terminated`). Note a pre-existing `cecd` "Put TV to sleep" inhibitor sits in `delay` mode.
- **The ladder must match what the box actually renders.** `plans/alien-4k.yaml` (rung
  `3840x2160`) now exists alongside the 1440p one. Pick the one matching `GameResolutionGlobal`, or the
  import gate will refuse — correctly.

## Why step 1 was the real gate

Step 1 is what Loadkit ultimately shells out to. If it does not produce a sealed bundle unattended, the
whole UI is plumbing around nothing. It is also the only step needing neither Docker, nor a deploy, nor
a binary host.

It is **not** a given. The concurrent operator-console session diagnosed three layered defects in this
exact path (see `standalone-benchmark-stall-root-cause` memory):

- **RC1** `BenchTimeout` was 6 minutes, hardcoded, not CLI-settable.
- **RC2** `steam.Close` does not actually kill the game — proven twice, needed `pkill`. The menu-nav
  path has a pkill fallback; **the standalone path never did.**
- **RC3** `steam.ProcessRunning` substring-matches the whole `ps` line, so the Proton wrapper chain
  (`reaper`, `srt-bwrap`, `pv-adverb`, all carrying `…/AI.exe …` in argv) matches. 7 processes matched
  `AI.exe`; only 1 was the game. So `WaitGone` can never observe the game as gone.

They shipped fixes. **Whether those fixes make a clean unattended run has not been confirmed** — their
last observed run was deliberately stopped, and an earlier claim that this path was "verified end-to-end
on hardware" was later retracted by that session as wrong. Treat step 1 as unproven until a bundle hash
exists.

## The published binary (step 5 — done 2026-08-05)

Uploaded to the **existing `loadkit-catalog` R2 bucket** under `releases/`, served by the
`dl.getloadkit.com` custom domain that already serves the Loadkit AppImage. Verified end to end: the
published `.sha256` matches, and a full re-download re-hashes to the same digest at the same size.

```
version   0.1.0+87f2683
url       https://dl.getloadkit.com/releases/rigbench-0.1.0-87f2683-linux-amd64
sha256    fbb1c7718b85677d9a3678f36310745430042ea4b599c88bf53789cb23b6bdd5
size      12304568
platform  linux / amd64   (the ONLY arch published — it is the only one ever run)
```

Paste those four values into a `runner-release` row once the catalog is deployed.

**Two rules that differ from the AppImage convention — do not copy it blindly:**

1. **rigbench URLs are VERSIONED and immutable; the AppImage's is deliberately unversioned and
   overwritten per release.** Copying that here would break the client: `runner.ts` caches at
   `<userData>/loadkit/bench/rigbench-<version>` and reuses any cached binary whose hash matches, so an
   overwritten URL means an existing client never re-downloads, while changing the bytes without
   bumping the version makes every cached client fail verification against a file it cannot replace.
   One immutable object per version.
2. **Build published binaries with `scripts/build.sh`, never `make build-linux`.** Only the former
   stamps the git commit, giving `0.1.0+<commit>`. `make build-linux` leaves a bare `0.1.0`, so every
   bundle it seals records a version that cannot identify which build produced it — and versioned URLs
   stop being unique. (The binaries deployed to the box during this session were unstamped; their
   bundles carry a bare `0.1.0`.)

Upload command shape (creds live in `apps/loadkit-catalog/.env`; the same S3 endpoint the AppImage
release process uses — see `apps/loadkit-site/RUNBOOK.md`):

```
aws s3 cp <binary> s3://loadkit-catalog/releases/rigbench-<ver>-linux-amd64 --endpoint-url "$S3_ENDPOINT"
```

**Caveat, stated plainly: this binary has never completed a clean unattended benchmark run.** It is
inert — nothing fetches it until a `runner-release` row points at it — but do not publish that row
until step 1 produces a sealed bundle.

## Open decisions for the operator

- **Where does the rigbench binary get hosted?** (step 5) `dl.getloadkit.com` is the obvious candidate
  and matches the self-distribution decision, but nothing is set up. Without it there is no
  runner-release, and without that the desktop client cannot obtain the binary at all.
- **Deploying `loadkit-catalog`** pulls current `main` forward, not just this change — the exact
  mechanism that previously drifted prod's schema and 500'd every lock-clearing write. Verify deploy
  state first.

## Explicitly not on this path

The `expect:` checkpoint work, content-box normalization, and the Cyberpunk signatures. All merged, all
sound, none of it needed for a `standalone_benchmark` game. Do not let it gate this.
