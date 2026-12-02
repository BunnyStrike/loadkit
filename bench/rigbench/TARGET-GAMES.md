# TARGET-GAMES — rigbench benchmark coverage roadmap

A **living list**, tied to what the operator actually owns. We work **owned** games first and
add the rest as they're purchased over the coming weeks. This is the single source that
reconciles three things that were drifting apart: what rigbench *can* bench (recipes/adapters),
what couchrig *wants* numbers for (its `games` collection), and what the operator *owns*.

## How a game reaches "live on the device page"
`own it` → `recipe` (a scripted route to its benchmark) → `3-pass run` → `rigbench push` →
`approved` → live. Benchmark-equipped games are CHEAP (one capture adapter + recipe).
Benchmark-less games need the generic **fixed-route** path first (see the fixed-route ticket).

## OWNED NOW — the actual work queue (2026-07, box was asleep so this is from the operator + session)
Steam: **Cyberpunk** (LIVE) · **Alien** · **Metro** · **Portal 2** · **SOTTR** · **Spider-Man Remastered** · **GTA V** · **Starfield**.  Epic: **Alan Wake 2**.
Recommended order (revised 2026-07-26 after checking which games ACTUALLY have a result-file benchmark AND aren't cap-bound):
1. **GTA V** — owned, built-in benchmark; needs an adapter + recipe + couchrig row. (Verify it isn't cap-bound like Alien.)
2. **Metro** — recipe + result-file benchmark exist; demanding; but desktop-GUI-driven (xdotool) so some friction. Needs runs + couchrig row.
3. **SOTTR** — result on-screen only → seal via the game's own result screenshot + MangoHud; recipe/adapter TBD.
4. **Portal 2** — Source timedemo; recipe exists but it's a 2011 title → likely light/cap-bound (Alien problem). Low value.
5. **Spider-Man / Starfield / Alan Wake 2** — DEMANDING and owned, but **NO built-in benchmark** → all need the generic **fixed-route** capture (unbuilt). Spider-Man is the best FIRST fixed-route target. Alan Wake 2 also needs the Epic launcher path.

**DEAD/weak:** Alien — 60fps-capped via its own config + too light to differentiate (see the findings log). couchrig row (id 6) left mapped, data-less.

**Lesson:** "owned + has a benchmark" is NOT the filter — it must be **demanding AND has a clean result AND isn't cap-bound**. Most demanding modern games (Spider-Man, Starfield, Alan Wake 2, and per the strategic note MOST new releases) ship NO benchmark → the **fixed-route capability is the real unlock**, not more per-game adapters.

## Platform constraint (important)
rigbench is **Steam-native** — it launches by Steam appid and reads the Proton prefix under
`compatdata/`. **Prefer the Steam version of every game.** Epic-only titles (e.g. Alan Wake 2)
need a separate launcher path (Heroic/Legendary) that does not exist yet — deferred, flagged
per-game below.

---

## Tier 1 — OWNED + has a benchmark + recipe ready → work these NOW
| Game | Store | Benchmark | Recipe | couchrig row | Status |
|---|---|---|---|---|---|
| **Cyberpunk 2077** | Steam | ✅ built-in | ✅ | ✅ mapped | **LIVE — 57.78 fps** |
| Alien: Isolation | Steam | ✅ built-in | ✅ | ➕ add | 3 passes on box but MISSING preset+build → re-capture cleanly, then push |
| Metro Exodus | Steam | ✅ built-in (desktop GUI) | ✅ | ➕ add | needs a clean 3-pass run + couchrig row |
| Portal 2 | Steam | ✅ Source timedemo | ✅ | ➕ add | needs timedemo runs + couchrig row |
| Shadow of the Tomb Raider | Steam | ✅ built-in | ⚠ script only | ➕ add | has `sottr-bench.sh`; needs a recipe/adapter (MangoHud desktop capture over-reads — seal via the game's own result instead) |

## Tier 2 — has a benchmark, BUY + build one adapter each (as purchased)
_These are what hardware reviewers actually use in 2025–26 — benching the same titles makes couchrig's numbers directly comparable._
| Game | Store | Benchmark | couchrig row | Notes |
|---|---|---|---|---|
| **Monster Hunter Wilds** | Steam | ✅ free standalone tool | ➕ add | **TOP pick** — the 2025 GPU-test darling; huge device spread |
| Black Myth: Wukong | Steam | ✅ standalone tool | ✅ exists (unmapped) | already on couchrig; top-3 demanding |
| Assassin's Creed Shadows | Steam | ✅ built-in | ➕ add | AC series always ships one; demanding |
| Indiana Jones & the Great Circle | Steam | ✅ built-in | ➕ add | id Tech; reviewer staple |
| F1 25 | Steam | ✅ built-in | ➕ add | racing = couch-natural; lighter → shows handhelds hitting high fps |
| GTA V Enhanced | Steam | ✅ built-in | ➕ add | ubiquitous standard title (verify not cap-bound) |

## Tier 3 — NO built-in benchmark → generic fixed-route path (later)
_Blocked on the "generic MangoHud fixed-route capture" ticket._
| Game | Store | couchrig row | Notes |
|---|---|---|---|
| **Spider-Man Remastered** | Steam | ✅ mapped | **LIVE — 68.4 fps** (fixed-route, High/1440p/FSR-Q, VSync off). First fixed-route number ever. |
| **Starfield** | Steam | ✅ mapped | **LIVE — 62.1 fps** (fixed-route --no-swap additive, ship cockpit, Low/1440p/FSR-Perf, VSync off; cloud-safe). |
| **Alan Wake 2** | ⚠ **Epic-only** | ➕ add | operator's top wishlist pick, but the HARDEST: Epic launcher path AND no benchmark (fixed-route). Verify Steam availability at purchase. |
| STALKER 2 | Steam | ➕ add | UE5 Lumen, very demanding |
| Starfield | Steam | ✅ exists (unmapped) | already on couchrig |
| Kingdom Come Deliverance 2 | Steam | ✅ exists (unmapped) | already on couchrig; confirm no built-in bench |
| Oblivion Remastered | Steam | ➕ add | UE5, demanding |

---

## Notes
- **couchrig `games` today:** cyberpunk-2077 (mapped/live), starfield, black-myth-wukong, kingdom-come-2, spider-man-remastered (all unmapped). Every other target above needs a couchrig `games` row added (`➕ add`) before its push will write a row.
- **2026 releases:** coverage thins past ~Jan 2026 — revisit for the latest before locking further.
- **Ownership drives order.** Update the "OWNED NOW" queue as games are bought; pull each newly-owned title into the work order.

## Strategic direction (why this matters — sets what the framework must become)
This is not a one-box hobby list. The measured numbers are a **platform asset**: they feed
**gamesrevealed.com** and are shared across the **revealed.social** platform to anyone who needs
them — and the data (or the tool itself) may be a **paid product**. So accuracy + provenance +
comparability aren't nice-to-haves; they're what makes the numbers sellable and trustworthy to
third parties.

The growth curve is **new games, fast.** The plan is to benchmark as many NEW releases as we can
get **dev-provided copies** for — possibly alongside **reviews** with those devs. That means the
future framework's north star is **rapid onboarding of an unfamiliar game**: the generic
**fixed-route** capture (for benchmark-less games) and **AI-assisted route authoring** (point it at
a new game, have it discover the path to a repeatable measurement) become the highest-leverage
investments — because most new games won't ship a built-in benchmark, and a dev drop can't wait
weeks for a hand-authored recipe. Build brick-by-brick now (owned games, benchmark-first), but
architect the runner so a brand-new title is a config/recipe add, not a code fork.
