# Game suite v1 — the catalog's opening slate

**Status:** draft for operator content (two Linux-distro videos, then vs Windows).
**Rule:** the catalog is popularity-first (§C4d). This slate is chosen for what people search
for, organised by what each title *tests*, so the suite says something about a machine rather
than repeating one bottleneck twenty times.

Every title is **owned by the operator** unless marked otherwise. Version confirmed with the
operator 2026-07-22.

## Automation tiers

- **A — benchmark mode / standalone exe.** Cheapest to automate, most repeatable, best for
  cross-distro comparison. `uinput` (verified working on hardware) drives the menu ones; the
  standalone exes need no input at all.
- **B — save scenario.** A packaged save at a fixed point, played a fixed duration (§C4b).
  Needs a human or `uinput` route to reach the start.
- **C — compat-only.** Recorded as launches / anti-cheat-blocked with a date + Proton version
  (§C5). Not benchmarked until support changes. Some of these are deliberate — see the protest
  list.

## Session mode (game vs desktop)
Session mode — `gamescope` (game mode) vs a `desktop` session — is a platform-id discriminator:
bundles captured in different modes get different platform IDs and are **never** averaged
together.

Recipes declare `requires_session` (`game` | `desktop` | `any`). `gamerun` prints
`session=<mode> (required: <req>)` on every run and refuses a confirmed wrong-mode run up front
(no crash, no garbage bundle) with a message telling the operator to switch modes.

Why it exists: two benchmark classes are gamescope-incompatible. Desktop/WinForms GUIs can't
create a window under gamescope (Metro's `Benchmark.exe`), and synthetic keyboard input doesn't
reach in-game binds under gamescope (blocks Portal 2 demo recording). Both work fine in a plain
SteamOS desktop (KDE) session.

Per-game modes so far:
- Alien: Isolation — `any` (works in gamescope)
- Portal 2 — `any` for playback; demo **recording** needs desktop
- Metro Exodus EE — `desktop` (gated, unverified)

## The slate

### Benchmark mode (tier A) — the reference spine
| title | version | note |
|---|---|---|
| Cyberpunk 2077 | — | UI benchmark flow (`RunGraphicsBenchmark`); RT-heavy; the industry's de-facto reference |
| Shadow of the Tomb Raider | the **Shadow** installment | built-in benchmark; a genre standard |
| Metro Exodus | **Enhanced Edition** | benchmark via `MetroExodus.exe -benchmark 1 -bench_output 1 …` (reverse-engineered); **needs a DESKTOP session** — its Benchmark.exe GUI + preset crash under gamescope. UNVERIFIED |
| Total War: WARHAMMER III | — | built-in benchmark; the only heavy-CPU-batch title with one |
| Forza Horizon 5 | **5** | built-in benchmark; open-world racing, streaming-bound |
| Red Dead Redemption 2 | — | built-in benchmark; RAGE engine, streaming/VRAM — a class nothing else covers |
| Ghost of Tsushima DC | — | built-in benchmark; well-optimised PS port, a "best case" datapoint |
| Alien: Isolation | — | **already emits a machine-readable result CSV**; ships `BENCHMARK_TEMPLATE.TXT`; 2014, frozen forever — the low-end benchmark anchor |
| Portal 2 | — | Source **timedemo** — deterministic, CLI-driven, no menu; the low-end anchor + known-good smoke test |

### Popular AAA — save scenario (tier B)
| title | note |
|---|---|
| Baldur's Gate 3 | Act 3 city is the CPU-sim test everyone quotes; also the CPU-bound entry |
| Elden Ring | **60 fps HARD LOCK** — a *playability* entry ("does it hold 60?"), never a throughput number. The cap detector will refuse to compare it |
| Hogwarts Legacy | traversal streaming + VRAM; a known stutter case |
| Dead Space (2023) | UE-adjacent horror, RT reflections |
| Resident Evil 4 | RE Engine; runs well, a mid-range sweet spot |
| Dying Light 2 | open-world + RT; scales across a wide range |

### CPU-bound — the class most suites skip
| title | note |
|---|---|
| Baldur's Gate 3 (Act 3) | doubles with the AAA slot |
| Project Zomboid | simulation; late-game map is brutal on a CPU |
| 7 Days to Die | voxel sim + streaming |
| Palworld | UE5 open-world sim; heavily searched |

### Handheld-class — Deck / Legion Go audience, runs on everything
| title | note |
|---|---|
| Hades | 2D, effectively unlimited fps — tests the *top* of the frametime range and pacing |
| Hollow Knight: Silksong | 2D, huge search volume |
| Dave the Diver | 2D-ish, popular, light |

### Competitive (tier B/C — Pico or compat)
| title | tier | note |
|---|---|---|
| Counter-Strike 2 | A/B | **free**, enormous search volume, high-fps, a real Linux datapoint. Owned |
| Deep Rock Galactic | B | co-op, EAC that DOES enable Linux — a working-anti-cheat datapoint |
| Helldivers 2 | C→B | kernel-adjacent AC; verify Linux status; Pico-only if it runs |
| ARC Raiders | C→B | **runs on Linux with EAC** — the on-camera contrast to Apex |
| Overwatch | B | Steam version reportedly works on Linux; verify |

### Compat-only — the protest list (tier C)
Recorded, dated, not benchmarked until the developer changes course. This *is* content — a
first-party, dated Linux-support ledger nobody else keeps.

| title | status | evidence |
|---|---|---|
| Apex Legends | **Linux blocked Oct 2024** by EA, citing cheats | ARC Raiders + The Finals use the *same* EAC and run fine — so this is a choice, not a limitation. The operator owns ARC Raiders and can show the contrast on camera |
| Fortnite | Epic declines Linux/Proton | — |

## Deferred, with placeholders that swap in cleanly
- **Black Myth: Wukong** — ships a standalone benchmark tool (cheap to automate) and is heavily
  searched, but it is a purchase and UE5 is already well represented. Not for current content;
  a recipe slot is reserved so it drops in without reshuffling the suite.

## The counting
Tier-A benchmark spine is **9 titles** — more than a "standard suite" needs, and that is a
strength: these are the exact titles other outlets benchmark, so the operator's first-party
numbers can be sanity-checked against the wider record. The AAA/CPU/handheld/competitive slots
are the catalog volume and grow past 20 over time. **20 is the opening slate, not a cap.**

## Open verification (do on device when it is back on the network)
1. Confirm each tier-A title's benchmark still exists and is reachable — several were checked by
   binary strings (§H7); confirm the rest.
2. Metro Exodus: ~~confirm the **Enhanced Edition** is installed~~ **CONFIRMED 2026-07-22** — the
   EE is installed (has the standalone benchmark exe). The base Metro Exodus and Last Light are
   also owned but only the EE carries the standalone benchmark.
3. Overwatch, Helldivers 2: confirm Linux launch status and record it (§C5).
4. Elden Ring: confirm the 60-lock still holds on current patch.
