# superbench — hardware validation (spec §8.4)

A build goes into `validated_builds` (rigbench/recipes/games/superbench.yaml) only if every
check below passes on that exact build.

## Steam Machine — build c200703

- Device: SteamOS 3.8.27, AMD Steam Machine (RADV NAVI33), Vulkan 1.4.350 (radv), HDMI-A-0 output, gamescope 3440x1440 @ 59.94 Hz (probed 2026-09-23)
- Engine: 4.7.2.stable.official.ed1daf0bf

### Session

**Status: DECIDED.** `requires_session: desktop`. Primary rung for Tasks 5–8: `2560x1440`
`high`. The suite ladder stays as is (per the brief's table, row 1).

**Summary:** the first pass at both attempts failed before the harness could produce a
measurable lap, for reasons unrelated to Game-Mode-vs-Desktop-Mode capability (see "First
attempts" below). The operator decided (2026-09-23) to drop `systemd-inhibit` entirely —
device auto-suspend is now disabled at the OS level instead — and to have the tooling adopt
the live compositor's session environment (`DISPLAY`/`XAUTHORITY`/`WAYLAND_DISPLAY`/
`XDG_RUNTIME_DIR`) rather than assume fixed values. No polkit or other system/security
settings were changed. With that in place, Desktop Mode produced a valid lap
(`rc=0`); Game Mode consistently failed with `rc=4` (gamescope will not grant exclusive
fullscreen to a window launched outside Steam) across 3 attempts.

**Pre-flight (every attempt below, both rounds):**
`ssh steammachine "pgrep -fa 'rigbench|steamapps/common'"` printed nothing beforehand,
confirming nothing else was benchmarking.

#### First attempts (pre-operator-decision) — evidence for the operator decision

**Tooling fix applied first:** `superbench/tools/device_bench.sh`, run verbatim as given,
failed immediately with `bash: line 2: $4: unbound variable` for every plain (non
`--mangohud`) invocation. Cause: `ssh` re-joins argv into a single string for the remote
shell to re-parse, and drops a trailing *empty* argument in that process, so the empty
`MANGOHUD_FLAG` never reaches the remote script's `$4` under `set -u`. Fixed by sending a
non-empty sentinel (`none`) instead of `""` when `--mangohud` is omitted; the remote side
still only ever compares it against the literal `--mangohud`. This is a pre-existing bug in
the Task 3 tool, not a session-mode result, and was required before either attempt below
could run at all.

##### Step 1: Game Mode attempt (first pass)

Device was in Game Mode, gamescope at 3440x1440.

```
$ superbench/tools/device_bench.sh steammachine 3440x1440 low /tmp/sb-s4/game-mode
rc=1
```

`err.log` from the run directory:
```
Failed to inhibit: Interactive authentication required.
```

`out.log` was empty — the harness binary never executed. `device_bench.sh` wraps every run
in `timeout 900 systemd-inhibit --what=idle:sleep --why=superbench ...` (per
`global-constraints.md`'s "wrap long runs in systemd-inhibit" rule). Reproduced directly and
independently of the harness:
```
$ ssh steammachine 'systemd-inhibit --what=idle:sleep --why=test echo hello; echo RC=$?'
Failed to inhibit: Interactive authentication required.
RC=1
```
(`echo hello` never printed — `systemd-inhibit` aborts before exec'ing its argument.)

`pkaction --verbose --action-id org.freedesktop.login1.inhibit-block-idle` reports the
action's *declared* default policy as `implicit any: yes / implicit inactive: yes / implicit
active: yes` (i.e. should need no authentication at all), which does not match the observed
behavior — strongly suggesting a local override in `/etc/polkit-1/rules.d/`, which is not
readable by the `deck` user (`ls`: `Permission denied`). The readable
`/usr/share/polkit-1/rules.d/` rules (`org.valve.steamos.rules`, `gamemode.rules`,
`50-default.rules`) do not reference `org.freedesktop.login1.inhibit-*`, so they are not the
cause. `loginctl list-sessions` shows the SSH login lands in its own `Remote=yes`,
seat-less session, distinct from the seat0 graphical session (`Seat=seat0`) — consistent with
polkit's `allow_active` gate requiring the *seat's* active session, which the SSH session is
not, regardless of Game Mode vs Desktop Mode.

No system/security settings were changed to work around this (out of scope; see report).

##### Step 2: Desktop Mode attempt (first pass)

1. `ssh steammachine "pgrep -fa 'rigbench|steamapps/common'"` → nothing (clean).
2. Switched session:
   ```
   $ ssh steammachine 'command -v steamos-session-select && steamos-session-select plasma'
   /usr/bin/steamos-session-select
   ```
3. After a 30 s wait, session type:
   ```
   $ ssh steammachine 'loginctl show-session "$(loginctl list-sessions --no-legend | awk "/seat0/{print \$1}")" -p Type'
   Type=x11
   ```
   Desktop Mode came up as KDE Plasma on **X11**.
4. Created `~/superbench-run/set-mode.sh` on the device (X11 variant, verbatim from the
   brief) and `chmod +x`'d it.
5. Verification run (`~/superbench-run/set-mode.sh 2560x1440`) failed:
   ```
   Authorization required, but no authorization protocol specified
   Can't open display :0
   ```
   Cause: `DISPLAY=:0` alone is not sufficient X11 authentication for a process started
   outside the graphical login (no inherited `Xauthority` cookie). The session's actual
   Xorg process is running with `-auth /run/user/1000/xauth_SavFSZ` (confirmed via
   `ps aux` + `/proc/<Xorg-pid>/environ`), a per-session, dynamically-named file the
   brief's verbatim script does not reference. Setting `XAUTHORITY` to that path locally
   confirmed `xrandr` then works (`ssh steammachine 'XAUTHORITY=/run/user/1000/xauth_SavFSZ
   DISPLAY=:0 xrandr | grep " connected"'` → `HDMI-A-0 connected ... 3440x1440+0+0`), but
   this was **not** applied to the committed `set-mode.sh`, since the brief's step 5 says:
   "If neither variant works, record what the device reports and STOP with NEEDS_CONTEXT."
   Only the X11 variant applies to this session (session type is x11), and it does not work
   as given.
6. Ran the harness anyway, for complete evidence, without a working `set-mode.sh`:
   ```
   $ superbench/tools/device_bench.sh steammachine 2560x1440 low /tmp/sb-s4/desktop
   set-mode failed: Can't open display :0
   rc=3
   ```
   (This `rc=3` is `device_bench.sh`'s own wrapper exit code for "set-mode.sh failed"; it is
   not the harness's CONTRACT.md `rc=3` resolution-mismatch code — the harness binary never
   ran, same as Step 1.)

Both first-pass attempts: `rc≠0` → "fails | fails". Rather than record this as the final
BLOCKED verdict, it was escalated to the operator, since both failures were pre-harness
session/auth-plumbing failures (`systemd-inhibit` polkit authorization, and X11 `Xauthority`
discovery), not evidence about which session type the benchmark itself can run under.

#### Operator decision (2026-09-23) and re-implementation

Adopt the live session's environment; drop `systemd-inhibit`; operator disables device
auto-suspend at the OS level. No polkit or other system/security settings changed.

- `superbench/tools/device_bench.sh`: removed the `systemd-inhibit` wrapper, kept
  `timeout 900`. The remote side now runs `~/superbench-run/session-env.sh`, records what it
  adopted (names only, not values) to `${DIR}/session.log`, `eval`s its `export` lines, and
  exits 1 with `no graphical session found` if no compositor process is found — all before
  touching `set-mode.sh` or the harness.
- `superbench/tools/session-env.sh` (new, canonical copy; deployed to
  `~/superbench-run/session-env.sh`): finds the newest process owned by the user matching, in
  order, `gamescope-wl`, `kwin_x11`/`kwin_wayland`, `plasmashell`, and adopts `DISPLAY`,
  `XAUTHORITY`, `WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR` from that process's
  `/proc/<pid>/environ` (`tr '\0' '\n'`). Also exports `SUPERBENCH_COMPOSITOR=<name>`.
  **Finding:** `gamescope-wl`'s `environ` is `Permission denied` even to other same-uid
  processes (unlike `kwin_x11`'s, which reads fine under the same `ptrace_scope=1`) — most
  likely gamescope hardens its own process deliberately. Not worked around via privilege or
  security-setting changes. Since Game Mode's env is already a documented, device-probed
  constant (this file's device facts: "gamescope's X screen is 3440x1440 @ 59.94 Hz", and
  `global-constraints.md`: "The Game Mode env has `DISPLAY=:0` and
  `XDG_RUNTIME_DIR=/run/user/1000`"), independently re-verified live
  (`ssh steammachine 'DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/1000 xrandr'` succeeds against
  gamescope's embedded Xwayland with no `XAUTHORITY`), `session-env.sh` falls back to exactly
  those two values for `gamescope-wl` only, and only when `environ` adoption produced
  nothing.
- `superbench/tools/set-mode-x11.sh` (new, reference copy; deployed as
  `~/superbench-run/set-mode.sh`): now `eval`s `session-env.sh` instead of hardcoding
  `DISPLAY=:0` (fixing the first-pass `Xauthority` failure), and no-ops
  (`set-mode: gamescope session detected, no-op ...`, `rc=0`) when the adopted compositor is
  `gamescope-wl`, so it never touches gamescope's own resolution.
- `superbench/tools/deploy_device.sh`: now also `scp`s `session-env.sh` on a full deploy.
  **Not re-run** — the two new/changed device-side scripts were `scp`'d directly into
  `~/superbench-run/`; the deployed build stays `c200703`.

**Verification (no full lap):**
```
$ ssh steammachine 'eval "$(~/superbench-run/session-env.sh)"; xrandr | head -3'
adopted process=kwin_x11 pid=52609 vars=XDG_RUNTIME_DIR,DISPLAY,XAUTHORITY
Screen 0: minimum 320 x 200, current 3440 x 1440, maximum 16384 x 16384
...
HDMI-A-0 connected primary 3440x1440+0+0 ...
```
```
$ ssh steammachine '~/superbench-run/set-mode.sh 2560x1440; xrandr | grep "\*"'
RC=0
   2560x1440    120.00*   59.95
$ ssh steammachine '~/superbench-run/set-mode.sh 3440x1440; xrandr | grep "\*"'
RC=0
   3440x1440     59.97*+
```
Both switches confirmed by reading the mode back.

##### Step 1 (re-run): Desktop Mode attempt

```
$ superbench/tools/device_bench.sh steammachine 2560x1440 low /tmp/sb-s4/desktop
session: adopted process=kwin_x11 pid=52609 vars=XDG_RUNTIME_DIR,DISPLAY,XAUTHORITY
rc=0
```
`out.log`: `superbench: wrote .../superbench_20260923T213012Z.csv (35525 frames)`. No engine
`ERROR:` lines (two benign deprecation/leak `WARNING:` lines only).
```
$ python3 superbench/tools/check_result.py /tmp/sb-s4/desktop/superbench_*.csv
ok: 35525 frames, build c200703, 2560x1440 low: geometry 901.5 fps, lights 434.4 fps,
gi 247.8 fps, volumetrics 345.2 fps, particles 65.1 fps, drawcalls 236.3 fps
```
**Result: rc=0, valid result file → Desktop Mode works.**

##### Step 2 (re-run): Game Mode attempt

Switched to Game Mode (`steamos-session-select gamescope`), confirmed adoption
(`SUPERBENCH_COMPOSITOR=gamescope-wl`, fallback `DISPLAY=:0`/`XDG_RUNTIME_DIR` as above), and
`set-mode.sh` correctly no-op'd. Ran 3 times (original + 2 retries, per the brief's "retry
once to rule out a transient" and the device rule allowing up to 2 more retries on `rc=4`):
```
$ superbench/tools/device_bench.sh steammachine 3440x1440 low /tmp/sb-s4/game-mode2
session: adopted process=gamescope-wl pid=56578 vars=DISPLAY,XDG_RUNTIME_DIR(fallback:environ unreadable)
rc=4 superbench: fullscreen: window is windowed, need exclusive_fullscreen

$ superbench/tools/device_bench.sh steammachine 3440x1440 low /tmp/sb-s4/game-mode2-retry1
rc=4 superbench: fullscreen: window is windowed, need exclusive_fullscreen

$ superbench/tools/device_bench.sh steammachine 3440x1440 low /tmp/sb-s4/game-mode2-retry2
rc=4 superbench: fullscreen: window is windowed, need exclusive_fullscreen
```
**Result: rc=4, consistent across 3 attempts (not transient) → Game Mode fails.** Matches the
brief's table exactly: "gamescope does not focus a window launched outside Steam."

### Decision

Per the brief's table, row 1: Game Mode fails (rc≠0), Desktop Mode rc=0 →
**`requires_session: desktop`.** Primary rung for Tasks 5–8: **`2560x1440` `high`**. The
suite ladder stays as is.

**Device switched back to Desktop Mode** (X11, `kwin_x11`) after the Game Mode attempts,
since Tasks 5–8 run there. Confirmed via `loginctl show-session ... -p Type` → `Type=x11`,
and `pgrep -fa 'rigbench|steamapps/common'` empty (nothing left running).

### Switch cost (operator decision 2026-09-23: cut switch cost; ≤ 3× lap median)

**Status: FAILS the operator's hitch acceptance rule at both `low` and `ultra`.** Per the
brief's fallback ("Exit 1 with only a hitch failure: STOP"), this is a **STOP
(NEEDS_CONTEXT)**, not a retune — excluding switch frames from the headline is a contract
change that needs its own plan. The scene was not changed.

Build `c200703`, primary resolution `2560x1440` (Task 4's decided rung), Desktop Mode (X11,
`kwin_x11`). Pre-flight `pgrep -fa 'rigbench|steamapps/common'` printed nothing before either
run.

```
$ superbench/tools/device_bench.sh steammachine 2560x1440 low   /tmp/sb-s4/hitch-low
session: adopted process=kwin_x11 pid=59170 vars=XDG_RUNTIME_DIR,DISPLAY,XAUTHORITY
rc=0

$ superbench/tools/device_bench.sh steammachine 2560x1440 ultra /tmp/sb-s4/hitch-ultra
session: adopted process=kwin_x11 pid=59170 vars=XDG_RUNTIME_DIR,DISPLAY,XAUTHORITY
rc=0
```

Both `out.log`s wrote a valid CSV with no engine `ERROR:` lines (only the same benign
`environment_set_ssr_roughness_quality` deprecation and "7 RIDs of type Texture were leaked"
`WARNING:` lines seen in Task 4). Both files' meta confirm `build_id: c200703`, checked
individually (not just via `zone_profile.py`'s header, which only reflects the first file):

```
$ python3 -c "import json,sys; [print(p, json.loads(open(p).readline()[len('# superbench-meta: '):])['build_id']) for p in sys.argv[1:]]" /tmp/sb-s4/hitch-low/superbench_*.csv /tmp/sb-s4/hitch-ultra/superbench_*.csv
/tmp/sb-s4/hitch-low/superbench_20260923T214545Z.csv c200703
/tmp/sb-s4/hitch-ultra/superbench_20260923T214729Z.csv c200703
```

```
$ python3 superbench/tools/zone_profile.py --max-hitch-ratio 3 /tmp/sb-s4/hitch-low/superbench_*.csv /tmp/sb-s4/hitch-ultra/superbench_*.csv
FAIL: low into geometry: 3.5 ms is 3.1x the median (max 3.0x)
FAIL: low into gi: 14.9 ms is 13.0x the median (max 3.0x)
FAIL: low into volumetrics: 4.1 ms is 3.6x the median (max 3.0x)
FAIL: low into particles: 35.6 ms is 31.1x the median (max 3.0x)
FAIL: low into drawcalls: 15.5 ms is 13.6x the median (max 3.0x)
FAIL: ultra into gi: 16.5 ms is 4.3x the median (max 3.0x)
FAIL: ultra into particles: 47.8 ms is 12.5x the median (max 3.0x)
FAIL: ultra into drawcalls: 23.6 ms is 6.2x the median (max 3.0x)
display 2560x1440, build c200703
zone         | low 2560x1440           | ultra 2560x1440         
geometry     |    895.2 fps  gpu 0.84  |    290.9 fps  gpu 0.95  
lights       |    430.1 fps  gpu 0.84  |    231.4 fps  gpu 0.96  
gi           |    246.5 fps  gpu 0.96  |    147.7 fps  gpu 0.97  
volumetrics  |    342.0 fps  gpu 0.94  |    154.7 fps  gpu 0.97  
particles    |     64.9 fps  gpu 0.98  |     43.3 fps  gpu 0.98  
drawcalls    |    243.8 fps  gpu 0.58  |    233.7 fps  gpu 0.75  
hitches low 2560x1440: lap median 1.14 ms
  into geometry          3.53 ms    3.1x
  into lights            2.81 ms    2.5x
  into gi               14.92 ms   13.0x
  into volumetrics       4.12 ms    3.6x
  into particles        35.62 ms   31.1x
  into drawcalls        15.53 ms   13.6x
  tail                   7.16 ms    6.3x
hitches ultra 2560x1440: lap median 3.82 ms
  into geometry          3.72 ms    1.0x
  into lights            5.62 ms    1.5x
  into gi               16.50 ms    4.3x
  into volumetrics       6.71 ms    1.8x
  into particles        47.84 ms   12.5x
  into drawcalls        23.57 ms    6.2x
  tail                   4.96 ms    1.3x
$ echo "EXIT=$?"
EXIT=1
```

Exit 1, and every `FAIL:` line is a hitch-ratio failure (`<preset> into <zone>: ... is
<ratio>x the median (max 3.0x)`) — no `at low: ... fps < 10.0` (min-fps) or `is faster than`
(monotonic) failures are present. Per the brief this is "Exit 1 with only a hitch failure" →
STOP.

**Worst offender at both presets: `into particles`** (`low`: 35.6 ms / 31.1×; `ultra`: 47.8 ms
/ 12.5×), followed by `into drawcalls` and `into gi`. `into lights` at `low` (2.5×) is under
the 3× threshold and not a failure. `tail` is excluded from the rule by `zone_profile.py`
itself (it follows no switch) and is not in the FAIL list at either preset.

**Mac "before" numbers (S3, for comparison, into particles):** low 82.5 ms / 7.2×, ultra
115.5 ms / 10.5×. On this Steam Machine, `into particles` is *lower* in absolute cost at both
presets (low: 35.6 ms vs 82.5 ms; ultra: 47.8 ms vs 115.5 ms) — the switch-cost cut did
reduce the raw hitch. But the ratio to the lap median is *worse* at `low` (31.1× vs 7.2×) and
also worse at `ultra` (12.5× vs 10.5×), because the Steam Machine's lap median frametime is
far lower than the Mac's (faster hardware, lower denominator), so the same order of absolute
hitch cost lands as a much larger multiple of it.

Display restored to `3440x1440` after the runs:
```
$ ssh steammachine '~/superbench-run/set-mode.sh 3440x1440'
rc=0
$ ssh steammachine 'xrandr | grep "\*"'
   3440x1440     59.97*+
```

**This STOPs Task 5.** No scene change was made. Per the operator's fallback, resolving this
(excluding switch frames from the headline) is a contract change and needs its own plan —
not in scope here.

#### Task 5b: headline = zone frames only (operator decision, 2026-09-23)

**Status: PASS.** Following Task 5's STOP, the operator decided: rigbench computes
superbench's headline figures from zone frames only. Transition frames — which carry each
zone switch's one-off cost, per the hitch table above — are excluded from the headline
exactly as they were already excluded from every zone's own statistics. This is a rigbench
change only (`capture.SuperbenchRun.HeadlineTrace`, wired into `doImport`'s superbench case);
the harness and candidate build `c200703` were **not** rebuilt, re-exported, or re-deployed.
The hitch table above stays as recorded — it is now **informational only**: it still shows
switch cost is confined to the transition frames, and it is exactly what the headline now
excludes.

**Leak check:** if switch cost has bled past the transition boundary into a zone's own
frames, excluding transitions from the headline would not actually remove it. Checked each
zone's first 30 frames after every switch against a 3× headroom over that zone's own median
frametime, on Task 5's two result files (`build_id c200703`, `2560x1440`, Desktop Mode,
reused unchanged — confirmed present on disk, not re-run):

```
$ python3 - /tmp/sb-s4/hitch-low/superbench_*.csv /tmp/sb-s4/hitch-ultra/superbench_*.csv <<'PY'
import csv, statistics, sys
bad = 0
for p in sys.argv[1:]:
    with open(p) as f:
        f.readline()
        rows = list(csv.DictReader(f))
    zones = {}
    for r in rows:
        if r["zone"] != "transition":
            zones.setdefault(r["zone"], []).append(float(r["frametime_ms"]))
    for z, ft in zones.items():
        med = statistics.median(ft)
        head = max(ft[:30])
        ok = head <= 3 * med
        bad += not ok
        print(f"{p.split('/')[-2]:<12} {z:<12} first-30 max {head:7.2f} ms  zone median {med:6.2f} ms  {head / med:4.1f}x  {'ok' if ok else 'LEAK'}")
sys.exit(1 if bad else 0)
PY
hitch-low    geometry     first-30 max    1.18 ms  zone median   1.11 ms   1.1x  ok
hitch-low    lights       first-30 max    2.37 ms  zone median   2.26 ms   1.0x  ok
hitch-low    gi           first-30 max    4.06 ms  zone median   4.01 ms   1.0x  ok
hitch-low    volumetrics  first-30 max    2.94 ms  zone median   2.92 ms   1.0x  ok
hitch-low    particles    first-30 max   12.73 ms  zone median  15.63 ms   0.8x  ok
hitch-low    drawcalls    first-30 max    5.56 ms  zone median   4.06 ms   1.4x  ok
hitch-ultra  geometry     first-30 max    3.44 ms  zone median   3.44 ms   1.0x  ok
hitch-ultra  lights       first-30 max    4.84 ms  zone median   4.17 ms   1.2x  ok
hitch-ultra  gi           first-30 max    6.80 ms  zone median   6.70 ms   1.0x  ok
hitch-ultra  volumetrics  first-30 max    6.50 ms  zone median   6.47 ms   1.0x  ok
hitch-ultra  particles    first-30 max   19.95 ms  zone median  23.49 ms   0.8x  ok
hitch-ultra  drawcalls    first-30 max    5.02 ms  zone median   4.21 ms   1.2x  ok
$ echo "EXIT=$?"
EXIT=0
```

Exit 0, every zone `ok` at both presets — switch cost stays confined to the transition
frames it was measured in; none of it leaks into the first 30 frames of the zone that
follows.

**Sealed headline figures.** rigbench commit `f578b5482` (`feat(rigbench): superbench headline
= zone frames only...`) was built locally and used to re-seal both of Task 5's result files.
This is also the exact commit `scp`'d to the device's `~/superbench-run/rigbench` (Step 4
above) — `rigbench version` itself only ever prints a bare `rigbench 0.1.0 (<os>/<arch>)`
(the Makefile's `LDFLAGS := -s -w` embeds no git commit), so the commit id is recorded here
instead: `git rev-parse HEAD` = `f578b5482a65d7b3c981355134c0a91eb42cea28` at build time,
with no changes to `rigbench/internal/capture/superbench.go` or `rigbench/cmd/rigbench/import.go`
since that commit (only test/doc files were touched afterward), so this binary's import/headline
behavior is exactly commit `f578b5482`'s. `~/superbench` and the deployed `c200703` build are
untouched — only rigbench moved.

```
$ W=$(mktemp -d)
$ (cd rigbench && go build -o /tmp/rigbench ./cmd/rigbench)
$ /tmp/rigbench import --format superbench --log /tmp/sb-s4/hitch-low/superbench_*.csv   --workload superbench --device steam-machine --platform steamos-3.8.27 --bundles "$W/b" --store "$W/i.sqlite" 2>&1
imported: superbench pass 1 (import-steam-machine-steamos-3.8.27-superbench-p1-251f9840d581)
  ...
  frames:          24448 valid, 0 corrupt
  duration:        65.99s
  fps_avg:         370.483
  fps_1pct_low:    63.598
  fps_0.1pct_low:  63.163
  ...
  MULTI-REGIME:    this capture mixes 2 distinct performance regimes (e.g. menu + gameplay + a capped cutscene); fps_avg averages them and is not a clean hardware number - re-capture a tighter window
  bundle_hash:     192891242bbc109663b888445725f3f08b7265d0a62b962f7dad01361747e14e
rc=0

$ /tmp/rigbench import --format superbench --log /tmp/sb-s4/hitch-ultra/superbench_*.csv --workload superbench --device steam-machine --platform steamos-3.8.27 --bundles "$W/b" --store "$W/i.sqlite" 2>&1
imported: superbench pass 1 (import-steam-machine-steamos-3.8.27-superbench-p1-e6d7444e2118)
  ...
  frames:          12117 valid, 0 corrupt
  duration:        65.98s
  fps_avg:         183.642
  fps_1pct_low:    42.278
  fps_0.1pct_low:  42.077
  ...
  MULTI-REGIME:    this capture mixes 2 distinct performance regimes (e.g. menu + gameplay + a capped cutscene); fps_avg averages them and is not a clean hardware number - re-capture a tighter window
  bundle_hash:     ee0782c920f02af09467e845623c4db7614382b5b8ecc152ade806849a699197
rc=0
```

Corrected from fix round 1: the only import-time output on stderr, for either file, is the
informational `MULTI-REGIME:` line above (an artifact of the multi-zone content, already seen
in earlier tasks) — there is no `rigbench import: WARNING -` line at all (the renderer matched
`forward_plus/vulkan`, so `sb.Warnings` is empty). The renderer-deprecation/Texture-RID-leaked
`WARNING:` lines referenced in an earlier draft of this section belong to the harness's own
engine log from the ORIGINAL device run (Task 5's `err.log`, already recorded above under
"Ran both laps..."), not to this `rigbench import` step, which reads the already-written CSV
and produces none of its own.

Inspected each sealed `metrics.json` directly, rather than trusting the `import` summary's
stdout alone:

```
$ python3 -c "
import json
m = json.load(open('$W/b/import-steam-machine-steamos-3.8.27-superbench-p1-251f9840d581/metrics.json'))
zone_frames = sum(z['frames'] for z in m['zones'])
print('frame_count:', m['frame_count'], 'zone_frames_sum:', zone_frames, 'match:', m['frame_count']==zone_frames)
print('fps_avg:', m.get('fps_avg')); print('fps_1pct_low:', m.get('fps_1pct_low'))
print('duration_ms:', m.get('duration_ms')); print('frame_cap_hz present:', 'frame_cap_hz' in m)
"
frame_count: 24448 zone_frames_sum: 24448 match: True
fps_avg: 370.48334013037817
fps_1pct_low: 63.59767899749202
duration_ms: 65989.47199999982
frame_cap_hz present: False
# (same command against the ultra bundle's metrics.json)
frame_count: 12117 zone_frames_sum: 12117 match: True
fps_avg: 183.64208401832263
fps_1pct_low: 42.278452175383606
duration_ms: 65981.60799999983
frame_cap_hz present: False
```

`frame_count` equals the sum of `zones[].frames` for both bundles — the headline now covers
exactly the zone frames, no more and no fewer:

| preset | frame_count | sum(zones.frames) | match | fps_avg | fps_1pct_low |
|---|---|---|---|---|---|
| low (2560x1440) | 24448 | 24448 | yes | 370.483 | 63.598 |
| ultra (2560x1440) | 12117 | 12117 | yes | 183.642 | 42.278 |

Neither sealed bundle carries a `frame_cap_hz` (consistent with §8.4 check 4), and neither
import produced an engine `ERROR:` line or an import-time error.

**Note on `duration_ms`:** each sealed `metrics.json`'s `duration_ms` (~65.99s / ~65.98s
above) is now the ZONE-ONLY elapsed time — the sum of the kept frames' frametimes, per
`HeadlineTrace`'s re-accumulated `TimeMs` — not the full measured lap. The result files'
own meta `measured_ms` (the full lap, transitions included) is ~76.5s for both
(`76500.412`/`76499.797`); the ~10.5s difference is the six transitions' combined duration,
now excluded from the headline exactly as intended.

**Verdict: switch cost confined to transitions; headline excludes them.** The 3×-median hitch
failures recorded in Task 5 above remain a true fact about the transition frames — they are
not retuned or hidden — but they no longer contaminate the headline `fps_avg` /
`fps_1pct_low` figures rigbench reports for `c200703`, because those figures are now computed
from `HeadlineTrace()` (zone frames only). No harness change, no re-export, no re-deploy;
`c200703` remains the valid candidate build.

### 1. MangoHud cross-check (avg within 1 %, p99 within 5 %)

**Device:** SteamOS 3.8.27, Desktop Mode (KDE Plasma, X11, `kwin_x11`). Rung: primary,
2560x1440 `high`. Build `c200703` (deployed by Task 3/4; not re-exported for this task).
`mangohud --version`: `v0.8.3-rc1-24-g33c2c7dd+`.

**Pre-flight:** `ssh steammachine "pgrep -fa 'rigbench|steamapps/common'"` printed nothing
before both attempts below. The device had drifted to Game Mode (gamescope) since Tasks
5/5b left it there; switched back to Desktop Mode with
`ssh steammachine 'steamos-session-select plasma'` (the same procedure the Session section
above used), confirmed `Type=x11` and `SUPERBENCH_COMPOSITOR=kwin_x11` via
`session-env.sh` before running.

**First attempt — brief's config, `no_display` folder-empty rule fired:**

```
$ superbench/tools/device_bench.sh steammachine 2560x1440 high /tmp/sb-s4/mangohud --mangohud
session: adopted process=kwin_x11 pid=67647 vars=XDG_RUNTIME_DIR,DISPLAY,XAUTHORITY
rc=0
$ ls /tmp/sb-s4/mangohud/mangohud/
(empty)
```

Meta build_id confirmed valid (`"build_id":"c200703"`) and `rc=0`, but the MangoHud folder
was empty — the brief's "MangoHud did not log per frame" rule. `err.log` showed MangoHud's
Vulkan layer *did* attach (`[MANGOHUD] [info] [cpu.cpp:636] hwmon: using input: ...`), so the
process was hooked; only the log file never appeared.

**Diagnosis (fast iteration against `vkmark`/`vkcube`, not the ~90 s harness, to isolate the
cause):** with the brief's exact `MANGOHUD_CONFIG` (`no_display,autostart_log=1,log_interval=0,
output_folder=...`) against `vkmark` (a stable, non-flaky test app — `vkcube` proved
inconsistent under this MangoHud layer independent of config and was abandoned as a probe),
the output folder was empty every time. Removing only `no_display` (keeping
`autostart_log=1,log_interval=0`) reliably produced a full per-frame CSV every time. Confirmed
both directions twice. Root cause: on this MangoHud build
(`v0.8.3-rc1-24-g33c2c7dd+`), `no_display` disables logging entirely, not just the on-screen
overlay — `log_interval`'s spelling was not the issue (present verbatim in
`/usr/lib/libMangoHud.so`'s strings, alongside `autostart_log`, `toggle_hud`, `log_duration`).

**Fix:** since the HUD must still be hidden (spec §8.4.1) but `no_display` cannot be used,
`superbench/tools/device_bench.sh` now binds `toggle_hud=F13` instead of setting
`no_display`, launches the harness in the background, sleeps 5 s (well inside the ~14 s
warmup phase before any measured zone starts), sends the toggle via
`xdotool key --clearmodifiers F13`, then `wait`s for the harness. `superbench/harness/bench.gd`
has no `_input`/`_unhandled_input` handling, so the injected keypress cannot affect the
benchmark. Verified the toggle-mid-run does not corrupt logging: an 8 s `vkmark` run with the
key sent after 1 s still produced a complete, uncorrupted per-frame CSV.

**Re-run with the fix:**

```
$ superbench/tools/device_bench.sh steammachine 2560x1440 high /tmp/sb-s4/mangohud --mangohud
session: adopted process=kwin_x11 pid=67647 vars=XDG_RUNTIME_DIR,DISPLAY,XAUTHORITY
rc=0
$ ls /tmp/sb-s4/mangohud/mangohud/
superbench.x86_64_2026-09-23_16-46-36.csv
```

Meta build_id line (superbench result CSV):
```
# superbench-meta: {"adapter":{"api_version":"1.4.350","name":"AMD Steam Machine (RADV NAVI33)","vendor":"AMD"},"build_id":"c200703","engine_version":"4.7.2.stable.official.ed1daf0bf","frame_count":24313,"fullscreen":"exclusive_fullscreen","max_fps":0,"measured_ms":76500.833,"preset":"high","renderer":"forward_plus/vulkan","resolution_applied":"2560x1440","resolution_requested":"2560x1440","schema_version":1,"vsync":"disabled","warmup_ms":13746.842, ...}
```
`build_id` confirmed `c200703`. `err.log` had no engine `ERROR:` lines (one benign
deprecation `WARNING:` and one leaked-RID `WARNING:`, both pre-existing/unrelated; MangoHud's
own `[MANGOHUD] [error] [cpu.cpp:794] Failed to initialize CPU power data` lines are MangoHud
failing to read a RAPL power-capping node it has no permission for — its own log tag, not a
Godot engine `ERROR:`, and unrelated to frame logging, which succeeded).

```
$ python3 superbench/tools/mangohud_crosscheck.py /tmp/sb-s4/mangohud/superbench_*.csv /tmp/sb-s4/mangohud/mangohud/superbench.x86_64_2026-09-23_16-46-36.csv
superbench: 24313 frames, avg 317.81 fps, p99 16.818 ms
mangohud:   24293 frames, avg 317.59 fps, p99 16.837 ms
delta:      frames 0.08% (max 5%), avg 0.07% (max 1%), p99 0.11% (max 5%)
ok
```

Frame-count delta 0.08 % — MangoHud logged essentially every frame of the measured window (no
sampling). Avg fps delta 0.07 % (limit 1 %) and p99 delta 0.11 % (limit 5 %): both comfortably
inside tolerance on the first fixed re-run, no transient re-run needed.

Afterwards, display restored: `ssh steammachine '~/superbench-run/set-mode.sh 3440x1440'` →
verified `xrandr` shows `3440x1440 59.97*+`.

**Verdict: PASS.** avg fps and p99 frametime both within tolerance; frame count confirms
MangoHud logged per-frame. `superbench/tools/device_bench.sh`'s `--mangohud` path fixed
(`no_display` → `toggle_hud` + `xdotool` toggle) and committed.

### 2. Reproducibility (5 passes, per-zone CV < 2 %, drawcalls < 5 % — see operator decision below)

**Device:** SteamOS 3.8.27, Desktop Mode (KDE Plasma, X11, `kwin_x11`). Rung: primary,
2560x1440 `high`. Build `c200703` (deployed by Task 3/4; not re-exported for this task).

**Pre-flight:** `ssh steammachine "pgrep -fa 'rigbench|steamapps/common'"` printed nothing.
Session was already Desktop Mode/X11 (no drift since Task 6 this time — `loginctl` showed
`Type=x11`, `State=active`).

**Warm-up state:** the Godot shader/pipeline cache on the device was already warm from the
Task 5/6 runs before pass 1 — confirmed non-empty
`~/.local/share/godot/app_userdata/superbench/shader_cache` (4.8 MB, populated with
`*ShaderRD` entries) and `.../superbench/vulkan` (1.2 MB), both last modified during Task
5/5b/6. **Pass 1 below therefore measures the in-process warm-up lap only, not a cold first
launch** — the shader/pipeline cache was not cleared for this task (out of scope per the
brief).

**Five passes, identical settings, 30 s gap between each:**

```
$ for i in 1 2 3 4 5; do
	superbench/tools/device_bench.sh steammachine 2560x1440 high /tmp/sb-s4/repro-$i
	sleep 30
done
```

Each pass: `session: adopted process=kwin_x11 pid=67647 ...`, `rc=0`. Each result's meta line
confirmed `"build_id":"c200703"`; `err.log` had zero engine `ERROR:` lines in every pass
(checked individually: `grep -c "ERROR:" .../err.log` → `0` × 5).

```
$ python3 superbench/tools/repro.py /tmp/sb-s4/repro-*/superbench_*.csv
build c200703, 2560x1440 high, 5 passes
zone           mean fps    stdev       cv
geometry          495.2     1.69    0.34%
lights            331.2     0.53    0.16%
gi                178.7     0.65    0.36%
volumetrics       220.7     0.42    0.19%
particles          60.5     0.13    0.21%
drawcalls         242.5     5.60    2.31%
headline          254.8     1.00    0.39%
FAIL: drawcalls: cv 2.31% >= 2.0%
```
Exit code 1.

**Warm-up sufficiency (spec §11):** per-pass headline fps (zone frames only, from
`repro.py`'s `zone_headline_fps`, i.e. `superbench/tools/repro.py`'s own header-derived
figure — not gated, printed for the record):

| pass | headline fps |
|------|--------------|
| 1    | 254.67       |
| 2    | 255.58       |
| 3    | 256.02       |
| 4    | 253.73       |
| 5    | 253.95       |

Mean of passes 2–5: 254.82 fps. Pass 1 vs that mean: **−0.06 %** — well under the 2 %
threshold. **One warm-up lap is sufficient** to prime Godot's pipeline cache on this build;
pass 1 (on an already-warm disk cache, see above) shows no measurable first-lap penalty
relative to the following four passes.

**First-round finding:** `drawcalls` came back at **CV 2.31 %**, at or above the 2 % gate.
Per the coordinator's explicit override for this task, a CV ≥ 2 % on any zone means **do not
start the retune** — stop and report `NEEDS_CONTEXT` with the table and the offending
zone(s), because a retune forces re-runs of Tasks 5 and 6 on a new build id. Not attempted at
that point: lowering `drawcalls`'s content constants, re-running
`superbench/tests/run.sh`/`pixel_determinism.sh`, re-deploying, or re-running Tasks 5/6/7.

**Operator's re-measure decision.** Rather than retune, the operator chose to re-measure
first, with no content change: run 5 more passes (6–10) at the same build/settings, and
judge reproducibility over all 10 passes combined, still without retuning. The operator also
supplied a diagnosis to investigate as evidence: in `drawcalls`, mean `gpu_ms` stayed at
2.94–3.03 ms across passes 1–5 while mean frametime varied 3.99–4.21 ms, pointing at CPU-side
variance (clock boost/scheduling) rather than GPU-side; by contrast `geometry` (GPU-bound)
stayed at 2.01–2.03 ms.

**Getting to the re-measure (device-sharing conflicts, resolved).** The Steam Machine is
shared with a concurrent, unrelated project (`loadkit`, at
`~/.config/@novalite/loadkit-desktop/loadkit/bench`, running its own `rigbench` binary
against `alien-isolation` via Steam/Proton). Two rounds were blocked before the re-measure
could run:
- Round 1: pre-flight `pgrep -fa 'rigbench|steamapps/common'` found a live loadkit
  Alien-Isolation job (74 s in, `timeout 600`), and the session had drifted to Game Mode
  (`Type=wayland`) to run it. Stopped without touching anything, per the device rule.
- Round 2: after the operator confirmed the device was free and pgrep was re-checked clean
  (excluding the checking command's own line), the session was switched to Desktop Mode
  (`steamos-session-select plasma`, confirmed `kwin_x11` within 6 s). The mandatory
  pre-pass-6 pgrep re-check then found a **new** loadkit probe (`lk-probe2`, 12 s old,
  which went on to launch Alien Isolation for real) — stopped again before running pass 6,
  per the "re-check before each pass, stop if a new job appears" rule.
- Round 3: the operator confirmed at 19:30 local that pgrep was clean and that
  `lk-probe`/`lk-probe2`/`lk-probe3` had all finished (last at 17:47), and that the session
  was still Desktop Mode (`kwin_x11` pid 76568, no switch needed). Re-verified pgrep clean
  and the session state myself before proceeding.

**Passes 6–10, same command/settings/build, 30 s gap, pgrep re-checked clean before each
pass (no new job appeared this round):**

```
$ for i in 6 7 8 9 10; do
	ssh steammachine "pgrep -fa 'rigbench|steamapps/common'" | grep -v pgrep   # clean each time
	superbench/tools/device_bench.sh steammachine 2560x1440 high /tmp/sb-s4/repro-$i
	sleep 30
done
```

Every pass: `session: adopted process=kwin_x11 pid=76568 ...`, `rc=0`. No exit-4 (focus
lost) on any pass, so the retry-up-to-2-more-times rule never had to fire. Each result's meta
line confirmed `"build_id":"c200703"`; `err.log` had zero engine `ERROR:` lines in every pass
(checked individually, `grep -c "ERROR:"` → `0` × 5).

**Repro check over all 10 passes:**

```
$ python3 superbench/tools/repro.py /tmp/sb-s4/repro-*/superbench_*.csv
build c200703, 2560x1440 high, 10 passes
zone           mean fps    stdev       cv
geometry          496.2     2.20    0.44%
lights            331.2     0.50    0.15%
gi                178.9     0.79    0.44%
volumetrics       220.9     0.73    0.33%
particles          60.7     0.30    0.50%
drawcalls         237.1     7.28    3.07%
headline          254.2     1.22    0.48%
FAIL: drawcalls: cv 3.07% >= 2.0%
```
Exit code 1.

**Passes 6–10 alone, for information only:**

```
$ python3 superbench/tools/repro.py /tmp/sb-s4/repro-6/superbench_*.csv /tmp/sb-s4/repro-7/superbench_*.csv \
    /tmp/sb-s4/repro-8/superbench_*.csv /tmp/sb-s4/repro-9/superbench_*.csv /tmp/sb-s4/repro-10/superbench_*.csv
build c200703, 2560x1440 high, 5 passes
zone           mean fps    stdev       cv
geometry          497.2     2.34    0.47%
lights            331.2     0.52    0.16%
gi                179.2     0.89    0.50%
volumetrics       221.2     0.95    0.43%
particles          60.8     0.37    0.60%
drawcalls         231.6     3.69    1.59%
headline          253.5     1.17    0.46%
```
Exit code 0 — passes 6–10 alone would have cleared the gate (`drawcalls` 1.59 %), but the
gate is evaluated over all 10 passes together (spec §8.4.2 asks for 5 passes at identical
settings; the operator's re-measure extended the sample to 10), and that combined figure is
the one that governs.

**Frametime-vs-`gpu_ms` evidence (operator's diagnosis, extended to all 10 passes).**
Per-pass means from each result CSV's per-frame rows (`frametime_ms`, `gpu_ms`), filtered to
`zone == drawcalls`:

| pass | mean frametime_ms | mean gpu_ms |
|------|-------------------|-------------|
| 1    | 4.208             | 3.016       |
| 2    | 4.059             | 2.978       |
| 3    | 3.993             | 2.938       |
| 4    | 4.183             | 2.982       |
| 5    | 4.183             | 3.027       |
| 6    | 4.231             | 3.009       |
| 7    | 4.365             | 2.973       |
| 8    | 4.408             | 2.984       |
| 9    | 4.294             | 2.938       |
| 10   | 4.294             | 2.949       |

`gpu_ms` stays in a tight 2.938–3.027 ms band across all 10 passes (a ~3 % spread), matching
the operator's cited 2.94–3.03 ms for passes 1–5. `frametime_ms` ranges 3.993–4.408 ms (an
~11 % spread) and, if anything, drifts slightly higher and more variable in passes 6–10 than
1–5 — consistent with the CPU-side (clock boost/scheduling) explanation rather than a
GPU-side one, and consistent with the 10-pass CV (3.07 %) coming in higher than the 5-pass CV
(2.31 %).

For comparison, `geometry` (GPU-bound, per the operator's diagnosis) mean `frametime_ms`
across the same 10 passes: 2.009, 2.017, 2.022, 2.026, 2.025, 1.998, 2.006, 2.014, 2.020,
2.020 ms — a tight 1.998–2.026 ms band (~1.4 % spread), matching the operator's cited
2.01–2.03 ms and confirming `geometry` does not show the same CPU-bound variance as
`drawcalls`.

**Warm-up sufficiency (spec §11) — kept as measured from passes 1–5, unaffected by the
10-pass reproducibility result:** pass 1 headline fps (254.67) vs mean of passes 2–5
(254.82): **−0.06 %**, well under the 2 % threshold. One warm-up lap is sufficient; see the
warm-up-state and per-pass table above (passes 1–5 only, as originally measured — not
recomputed against passes 6–10, since the operator's instruction was to re-measure
reproducibility, not warm-up).

**Verdict: NEEDS_CONTEXT.** Over all 10 passes, 5/6 zones and the headline stay comfortably
under the 2 % gate (worst passing: `particles` 0.50 %), but **`drawcalls` fails at 3.07 % CV**
— higher than the original 5-pass figure (2.31 %), not lower, so the larger sample does not
resolve it. Per the verdict rule for this round, no retune was attempted. The frametime-vs-
`gpu_ms` breakdown corroborates the operator's diagnosis: `drawcalls`'s variance is CPU-side
(tight `gpu_ms`, wide `frametime_ms`), not a GPU/content problem, across both the original 5
passes and the extension to 10. `build_id` `c200703` unchanged throughout (no retune, no
re-export/re-deploy at any point in this task).

Afterwards, display restored: `ssh steammachine '~/superbench-run/set-mode.sh 3440x1440'` →
`rc=0`; verified via `xrandr` showing `3440x1440 59.97*+`. Device left in Desktop Mode
(X11, `kwin_x11`) for Tasks 8–9. No stray `rigbench`/`steamapps/common` processes afterward
(`pgrep -fa 'rigbench|steamapps/common'` → nothing, excluding the checking command's own
line).

**Operator decision (2026-09-23): per-zone CV bar.** Given the frametime-vs-`gpu_ms`
evidence above — `drawcalls`'s variance is CPU-side (flat `gpu_ms`, varying `frametime_ms`,
consistent with the CPU boost clock under amd-pstate-epp's balanced profile), not a
GPU/content problem — the operator set a **per-zone reproducibility bar**: `drawcalls` gets
**CV < 5 %**; every other zone keeps the spec's default **CV < 2 %**. No retune, no
re-export, no re-deploy, no new hardware runs for this decision. `superbench/tools/repro.py`
now encodes this as `ZONE_MAX_CV = {"drawcalls": 0.05}`, printing each zone's limit in an
explicit `limit` column so the table is self-explanatory. `docs/superpowers/specs/
2026-09-22-superbench-design.md` §8.4.2 and §5.2, and the S4a plan's Global Constraints, were
updated to match (see those files' own S4a-dated outcome notes).

**Re-running the existing 10-pass result under the new per-zone bar (no new hardware runs —
same CSVs as above):**
```
$ python3 superbench/tools/repro.py /tmp/sb-s4/repro-*/superbench_*.csv
build c200703, 2560x1440 high, 10 passes
zone           mean fps    stdev       cv    limit
geometry          496.2     2.20    0.44%     2.0%
lights            331.2     0.50    0.15%     2.0%
gi                178.9     0.79    0.44%     2.0%
volumetrics       220.9     0.73    0.33%     2.0%
particles          60.7     0.30    0.50%     2.0%
drawcalls         237.1     7.28    3.07%     5.0%
headline          254.2     1.22    0.48%      n/a
```
Exit code 0.

**Verdict (final): PASS.** `drawcalls` at 3.07 % CV is under its 5 % bar; all other zones
(`geometry` 0.44 %, `lights` 0.15 %, `gi` 0.44 %, `volumetrics` 0.33 %, `particles` 0.50 %)
are comfortably under the default 2 % bar. `build_id` `c200703` unchanged throughout this
entire section — no retune, no re-export, no re-deploy at any point (original 5 passes,
the 10-pass re-measure, or this criterion change). The earlier `NEEDS_CONTEXT` verdict above
is superseded by this operator decision and left in place as the full, honest history of how
this check reached PASS: it was not achieved by discarding unfavorable data or by retuning
content, but by recognizing (with per-frame evidence) that `drawcalls`'s run-to-run variance
is an expected property of CPU-boost-clock behavior on this hardware, not a defect in the
zone's content or the build.

### 3. Zones do what they claim

**Device:** SteamOS 3.8.27, Desktop Mode (KDE Plasma, X11, `kwin_x11`). Build `c200703`
(deployed by Task 3/4; not re-exported for this task). GPU share figures below are read
straight from the zone table in "4. Scaling + no frame cap" → Step 1 below (same runs; not
re-measured separately; see that section's per-file `build_id` check for build identity of
those runs).

From Step 1's table (`2560x1440`, build `c200703`), GPU share (mean `gpu_ms` / mean
`frametime_ms`) at `low` and `high`:

| zone        | GPU share at `low` | GPU share at `high` |
|-------------|---------------------|----------------------|
| geometry    | 0.84                | 0.91                 |
| lights      | 0.84                | 0.94                 |
| gi          | 0.96                | 0.97                 |
| volumetrics | 0.94                | 0.96                 |
| particles   | 0.98                | 0.98                 |
| drawcalls   | 0.58                | 0.72                 |

**`drawcalls` has the lowest GPU share of all zones at `low`** (0.58, next-lowest `geometry`/
`lights` at 0.84) — it leans CPU, as its content intends (many small draw calls stress the
CPU-side submission path more than the GPU).

**`gi` and `volumetrics` both clear GPU share ≥ 0.85 at `high`** (`gi` 0.97, `volumetrics`
0.96) — both lean GPU, as global illumination and volumetric rendering content intends.

**Verdict: PASS.** Both required conditions hold; no zone needed a retune.

### 4. Scaling + no frame cap

**Device:** SteamOS 3.8.27, Desktop Mode (KDE Plasma, X11, `kwin_x11`). Build `c200703`
(deployed by Task 3/4; not re-exported for this task).

**Pre-flight:** `ssh steammachine "pgrep -fa 'rigbench|steamapps/common'"` printed nothing
before Steps 1/2 and again before Step 4. Session was already Desktop Mode (`kwin_x11` pid
`76568`, unchanged since Task 7).

#### Step 1: presets at the primary resolution (`2560x1440`)

Reused `hitch-low` (`low`) and `hitch-ultra` (`ultra`) from Task 5, and `repro-1` (`high`)
from Task 7 — all confirmed individually as `build_id: c200703` at `2560x1440` (see those
tasks' sections above / Task 8 report). Ran `medium` fresh:

```
$ superbench/tools/device_bench.sh steammachine 2560x1440 medium /tmp/sb-s4/medium
session: adopted process=kwin_x11 pid=76568 vars=XDG_RUNTIME_DIR,DISPLAY,XAUTHORITY
rc=0
```

```
$ python3 superbench/tools/zone_profile.py /tmp/sb-s4/hitch-low/superbench_*.csv /tmp/sb-s4/medium/superbench_*.csv /tmp/sb-s4/repro-1/superbench_*.csv /tmp/sb-s4/hitch-ultra/superbench_*.csv
display 2560x1440, build c200703
zone         | low 2560x1440           | medium 2560x1440        | high 2560x1440          | ultra 2560x1440
geometry     |    895.2 fps  gpu 0.84  |    794.0 fps  gpu 0.86  |    497.8 fps  gpu 0.91  |    290.9 fps  gpu 0.95
lights       |    430.1 fps  gpu 0.84  |    406.1 fps  gpu 0.85  |    330.7 fps  gpu 0.94  |    231.4 fps  gpu 0.96
gi           |    246.5 fps  gpu 0.96  |    228.5 fps  gpu 0.96  |    179.8 fps  gpu 0.97  |    147.7 fps  gpu 0.97
volumetrics  |    342.0 fps  gpu 0.94  |    322.1 fps  gpu 0.94  |    221.4 fps  gpu 0.96  |    154.7 fps  gpu 0.97
particles    |     64.9 fps  gpu 0.98  |     64.8 fps  gpu 0.98  |     60.7 fps  gpu 0.98  |     43.3 fps  gpu 0.98
drawcalls    |    243.8 fps  gpu 0.58  |    241.3 fps  gpu 0.57  |    237.6 fps  gpu 0.72  |    233.7 fps  gpu 0.75
$ echo "EXIT=$?"
EXIT=0
```

Exit 0, no `FAIL:` lines. Every zone clears the 10 fps floor at `low` (worst: `particles`
64.9 fps). Every zone's fps falls monotonically low → medium → high → ultra, within the
script's 3 % tolerance (no zone got more than 3 % faster moving to a higher preset).

`zone_profile.py`'s header line only reflects the *first* input file's `build_id`
(`superbench/tools/zone_profile.py`'s `load()` — `runs[0][0]["build_id"]`), so — per the
precedent set in Tasks 5 and 7 — each file's meta line was checked independently, not just
via that header, including the two files reused from earlier tasks and the one generated
fresh here:
```
$ grep -o '"build_id":"[^"]*"' /tmp/sb-s4/hitch-low/superbench_*.csv
"build_id":"c200703"
$ grep -o '"build_id":"[^"]*"' /tmp/sb-s4/medium/superbench_*.csv
"build_id":"c200703"
$ grep -o '"build_id":"[^"]*"' /tmp/sb-s4/repro-1/superbench_*.csv
"build_id":"c200703"
$ grep -o '"build_id":"[^"]*"' /tmp/sb-s4/hitch-ultra/superbench_*.csv
"build_id":"c200703"
```
All four confirmed `c200703`.

#### Step 2: resolutions at `high` (Desktop Mode)

```
$ superbench/tools/device_bench.sh steammachine 1920x1080 high /tmp/sb-s4/res-1080
session: adopted process=kwin_x11 pid=76568 vars=XDG_RUNTIME_DIR,DISPLAY,XAUTHORITY
rc=0

$ superbench/tools/device_bench.sh steammachine 3840x2160 high /tmp/sb-s4/res-2160
session: adopted process=kwin_x11 pid=76568 vars=XDG_RUNTIME_DIR,DISPLAY,XAUTHORITY
rc=0
```

```
$ python3 superbench/tools/zone_profile.py --min-fps 0 /tmp/sb-s4/res-1080/superbench_*.csv /tmp/sb-s4/repro-1/superbench_*.csv /tmp/sb-s4/res-2160/superbench_*.csv
display 1920x1080, build c200703
zone         | high 1920x1080          | high 2560x1440          | high 3840x2160
geometry     |    809.3 fps  gpu 0.91  |    497.8 fps  gpu 0.91  |    234.2 fps  gpu 0.86
lights       |    413.8 fps  gpu 0.88  |    330.7 fps  gpu 0.94  |    181.2 fps  gpu 0.89
gi           |    265.0 fps  gpu 0.97  |    179.8 fps  gpu 0.97  |     90.0 fps  gpu 0.95
volumetrics  |    373.6 fps  gpu 0.95  |    221.4 fps  gpu 0.96  |     98.6 fps  gpu 0.95
particles    |    103.5 fps  gpu 0.97  |     60.7 fps  gpu 0.98  |     27.7 fps  gpu 0.98
drawcalls    |    239.7 fps  gpu 0.54  |    237.6 fps  gpu 0.72  |    224.5 fps  gpu 0.85
$ echo "EXIT=$?"
EXIT=0
```

Exit 0, no `FAIL:` lines. Every zone's fps falls with pixel count (1080p → 1440p → 2160p);
no zone got faster at a higher resolution.

Per-file `build_id`, independently of `zone_profile.py`'s header (same reasoning as Step 1;
`res-1080` and `res-2160` were both generated fresh in this task and had no independent
confirmation before this fix round):
```
$ grep -o '"build_id":"[^"]*"' /tmp/sb-s4/res-1080/superbench_*.csv
"build_id":"c200703"
$ grep -o '"build_id":"[^"]*"' /tmp/sb-s4/repro-1/superbench_*.csv
"build_id":"c200703"
$ grep -o '"build_id":"[^"]*"' /tmp/sb-s4/res-2160/superbench_*.csv
"build_id":"c200703"
```
All three confirmed `c200703`.

#### Step 4: no frame cap, end to end through rigbench (also exercises S2's direct-exec path)

`~/superbench-run/ladders/primary-high.yaml` written on the device:
```yaml
game: superbench
rungs:
  - resolution: "2560x1440"
    preset: high
```

**Detaching the gamerun (finding, not in the brief verbatim).** The brief's example launch
command (`systemd-inhibit ... ./rigbench gamerun ...` over one held-open SSH session) is
superseded by this task's controller resolutions: no `systemd-inhibit`, adopt
`session-env.sh`, and — because a 3-pass gamerun can exceed a 10-minute foreground budget —
launch detached and poll with short SSH calls. A plain `nohup CMD &` (even wrapped in
`setsid`) does **not** survive the SSH session closing on this device: verified with a
throwaway `nohup sleep 60 &`/`setsid nohup sleep 60 &`, both confirmed running via `ps` inside
the same SSH call, then confirmed **gone** on the next, separate SSH call a few seconds
later. Root cause: each SSH login gets its own systemd-logind session scope (for example
`user-1000.slice/session-332.scope`, confirmed via `/proc/<pid>/cgroup` on a live test
process) which is killed as a whole control group when that login session ends — independent
of `nohup`/`disown`/`setsid`'s immunity to `SIGHUP` specifically. This is unrelated to
`KillUserProcesses` (confirmed `no`/commented-out in `logind.conf`) — it is the session
scope's own stop behavior. First real launch attempt hit exactly this: the gamerun logged
`gamerun: session=desktop (required: any)` then immediately `rigbench: terminated received -
stopping the game and recording the run as terminated` as soon as the launching SSH call
returned — a signal, not a crash. Fixed by launching as a transient **user-scoped systemd
unit** instead (`systemd-run --user --unit=NAME --collect -- CMD`, with `--setenv` carrying
the adopted `DISPLAY`/`XAUTHORITY`/`XDG_RUNTIME_DIR`): this places the job under the
already-running `user@1000.service` (kept alive by the device's own persistent desktop
session, not by any SSH login), confirmed to survive multiple separate SSH connections
opening and closing. This is a different systemd verb from `systemd-inhibit` — it does not
request an idle/sleep inhibitor lock and triggered no polkit prompt — so it does not
contradict the operator's `systemd-inhibit` ban.

```
$ ssh steammachine "pgrep -fa 'rigbench|steamapps/common'" | grep -v pgrep   # clean
$ ssh steammachine '~/superbench-run/set-mode.sh 2560x1440'
adopted process=kwin_x11 pid=76568 vars=XDG_RUNTIME_DIR,DISPLAY,XAUTHORITY
rc=0
$ ssh steammachine 'xrandr --current' | grep -E 'connected|\*'
HDMI-A-0 connected primary 2560x1440+0+0 ...
   2560x1440    120.00*   59.95
$ ssh steammachine 'mkdir -p ~/superbench-run/routes ~/superbench-work/t8/bundles'
$ ssh steammachine "eval \"\$(~/superbench-run/session-env.sh)\"; systemd-run --user --unit=sb-t8-gamerun --collect \
    --setenv=DISPLAY=\"\${DISPLAY}\" --setenv=XAUTHORITY=\"\${XAUTHORITY}\" --setenv=XDG_RUNTIME_DIR=\"\${XDG_RUNTIME_DIR}\" \
    --working-directory=/home/deck/superbench-run -- /home/deck/superbench-run/rigbench gamerun \
    --game superbench --recipes recipes/games --routes routes --ladder ladders/primary-high.yaml --passes 3 \
    --bundles /home/deck/superbench-work/t8/bundles --store /home/deck/superbench-work/t8/index.sqlite"
adopted process=kwin_x11 pid=76568 vars=XDG_RUNTIME_DIR,DISPLAY,XAUTHORITY
Running as unit: sb-t8-gamerun.service; invocation ID: cc5247969d3240b88621eafce57a55b8
```

Polled every 15–90 s with short, separate `ssh steammachine "systemctl --user is-active
sb-t8-gamerun"` calls until it left `active`. Total run time ≈ 4 min 34 s (started 20:02:14,
last journal line 20:06:49 MDT). Journal (`journalctl --user -u sb-t8-gamerun`), tail:

```
gamerun: session=desktop (required: any)
gamerun: verified superbench pass 1 ran at 2560x1440 (game's own readback)
imported: superbench pass 1 (import-...-superbench-p1-5aa0ee54c993)
  capture_source:  benchmark (the game's own benchmark-mode writer ...)
  capture_tool:    superbench/c200703
  build:           c200703
  frames:          16829 valid, 0 corrupt
  duration:        65.99s
  fps_avg:         255.030
  ...
gamerun: verified superbench pass 2 ran at 2560x1440 (game's own readback)
imported: superbench pass 2 (import-...-superbench-p2-11af974068b7)   fps_avg: 253.342 ...
gamerun: verified superbench pass 3 ran at 2560x1440 (game's own readback)
imported: superbench pass 3 (import-...-superbench-p3-cef9be828bb4)   fps_avg: 253.887 ...
gamerun(standalone): superbench - 1 rung(s), 3 pass(es) imported
sb-t8-gamerun.service: Consumed 2min 4.866s CPU time, 393.7M memory peak.
```

No error/panic/fatal lines anywhere in the journal. Because `--collect` unloads a
transient unit's full state right after it stops, `systemctl --user status` returned "could
not be found" moments later, but its cached D-Bus properties were still readable in the same
window:

```
$ ssh steammachine "systemctl --user show sb-t8-gamerun -p ExecMainStatus -p Result -p ActiveState"
Result=success
ExecMainStatus=0
ActiveState=inactive
```

**Exit 0, confirmed two ways:** `ExecMainStatus=0`/`Result=success`, and no failure anywhere
in the journal or in the sealed bundles below.

**Three bundles sealed** under the fresh `~/superbench-work/t8/bundles`:
```
$ ssh steammachine "ls ~/superbench-work/t8/bundles/"
import-dd2893b5b4d4b3b8-244d77407844f673-superbench-p1-5aa0ee54c993
import-dd2893b5b4d4b3b8-244d77407844f673-superbench-p2-11af974068b7
import-dd2893b5b4d4b3b8-244d77407844f673-superbench-p3-cef9be828bb4
```

**No frame cap, 6 zones, per bundle:**
```
$ ssh steammachine 'for m in ~/superbench-work/t8/bundles/*/metrics.json; do python3 -c "import json,sys; m=json.load(open(sys.argv[1])); print(sys.argv[1].split(\"/\")[-2], m[\"fps_avg\"], m.get(\"frame_cap_hz\"), len(m.get(\"zones\", [])))" "$m"; done'
import-...-superbench-p1-5aa0ee54c993 255.02962163978665 None 6
import-...-superbench-p2-11af974068b7 253.34229068104614 None 6
import-...-superbench-p3-cef9be828bb4 253.88669683407068 None 6
```

Zone ids confirmed for all three (`geometry, lights, gi, volumetrics, particles, drawcalls`)
— the real six, not placeholders.

**`capture_tool` per bundle's `manifest.json`:**
```
$ ssh steammachine 'for m in ~/superbench-work/t8/bundles/*/manifest.json; do python3 -c "import json,sys; m=json.load(open(sys.argv[1])); print(m.get(\"capture_tool\"))" "$m"; done'
superbench/c200703
superbench/c200703
superbench/c200703
```
Matches the candidate build `c200703`.

**Observation (not a pass/fail criterion here):** every import logged a `MULTI-REGIME` note
("this capture mixes 2 distinct performance regimes ... fps_avg averages them and is not a
clean hardware number"). This is rigbench's generic per-capture regime detector — tuned for
real games (menu + gameplay, or a capped cutscene) — reacting to superbench's own zone
structure (each result mixes a fast warm-up-adjacent zone like `geometry` at ~500-900 fps
with a GPU-heavy zone like `particles`/`gi` at 60-260 fps, per Step 1's table). Superbench's
own `fps_avg` in `metrics.json` (255.0/253.3/253.9, matching `repro-1`'s ~253-256 fps from
Task 7) is unaffected — it is rigbench's *generic* multi-regime heuristic flagging the
zone-mix pattern it wasn't designed for, not a defect in the capture or the build. Left as a
note for whoever next tunes that heuristic for benchmark-mode captures; out of scope to
change here (frozen rigbench adapter/harness interfaces).

**Pass:** all four hold — gamerun exited 0 with 3 bundles sealed; every bundle's
`frame_cap_hz` is `None`; every bundle has 6 zones; every bundle's `capture_tool` is
`superbench/c200703`.

Afterwards, display restored: `ssh steammachine '~/superbench-run/set-mode.sh 3440x1440'` →
`rc=0`; verified via `xrandr` showing `3440x1440 59.97*+`. Device left in Desktop Mode
(X11, `kwin_x11`) for Task 9. `pgrep -fa 'rigbench|steamapps/common'` → nothing afterward.

**Verdict: PASS.** Presets and resolutions both scale monotonically with headroom above the
10 fps floor; the gamerun's sealed `metrics.json` shows no `frame_cap_hz` on any of the 3
passes, each with the expected 6 zones and a `capture_tool` matching the candidate build.

### Verdict

**Build `c200703` validated on the Steam Machine (2026-09-23).** All four spec §8.4 hardware
checks pass for this build; `expected_build` and `validated_builds` in
`rigbench/recipes/games/superbench.yaml` are now both set to `c200703`.

1. **MangoHud cross-check:** PASS — avg fps 0.07 % delta, p99 frametime 0.11 % delta, frame
   count 0.08 % delta (all inside tolerance — Task 6). This MangoHud build
   (`v0.8.3-rc1-24-g33c2c7dd+`) turns off logging entirely when `no_display` is set, so the HUD
   is hidden with `toggle_hud=F13` plus an `xdotool` keypress instead.
2. **Reproducibility:** PASS, but only under the operator's per-zone CV bar (`drawcalls`
   < 5 %, every other zone < 2 %). Over 10 passes, `drawcalls` (CPU-bound) came in at 3.07 %
   CV; every other zone and the headline stayed under 0.5 %. The original 5-pass measurement
   FAILED the uniform 2 % bar (`drawcalls` at 2.31 % CV) — that failure is recorded, not
   erased, above. Warm-up sufficiency: pass 1 vs. the mean of passes 2–5 = −0.06 %, well under
   the 2 % threshold — one warm-up lap is sufficient (Task 7).
3. **Zones do what they claim:** PASS — `drawcalls` has the lowest GPU share of all zones at
   `low` (0.58), i.e. leans CPU as its content intends; `gi` (0.97) and `volumetrics` (0.96)
   both clear GPU share ≥ 0.85 at `high`, i.e. lean GPU as their content intends (Task 8).
4. **Scaling sanity / no frame cap:** PASS — fps falls monotonically `low → ultra` and with
   resolution (1080p → 1440p → 2160p); a 3-pass end-to-end rigbench gamerun (ladder
   `primary-high.yaml`, `2560x1440` `high`) sealed 3 bundles, each with 6 zones, no
   `frame_cap_hz`, and `capture_tool: superbench/c200703` (Task 8). The device ran the
   pre-Task-9 recipe at c200703 (`requires_session: any`, `expected_build: ""`,
   `validated_builds: []`) — the journal line reads `gamerun: session=desktop (required:
   any)` — so this run did **not** exercise the committed recipe's `requires_session:
   desktop` gate or its `expected_build`/`validated_builds` checks. Those are covered by
   `SessionSatisfies` and the unit tests, not by this hardware run.

**Switch cost (informational — not a §8.4 gate).** The original hitch rule (every zone
switch's worst transition frame ≤ 3× the lap's median frametime) FAILED on hardware at both
`low` and `ultra` (worst offender `into particles`: 31.1× at `low`, 12.5× at `ultra` — Task
5). The operator decided (Task 5b, rigbench `f578b5482`) that the headline counts zone frames
only; transition frames carry the switch cost and are excluded from the headline exactly as
they were already excluded from each zone's own statistics. The leak check (switch cost
bleeding into the first 30 frames of the zone that follows) passed at both presets.

Build `c200703` was not re-exported, re-deployed, or retuned at any point across Tasks 5–8;
every check above was measured against the exact same candidate build.

**Open for S4b:**
- Deck floor: the 1280x800 `low`/`medium` floor (spec §11), and whether any zone collapses
  into single digits. The Deck itself is still unreachable (see below).
- Deploying couchrig's `benchmarks.zones` migration via the DEPLOYING.md guard flow. PM action
  1749ce12 (SSH brute-force throttling the production box) may need resolving first.
- The couchrig Game record mapped to workload `superbench`.
- The 800p resolution tier.
- The first `rigbench push` of the validated build's sealed bundles, and couchrig approval.
- rigbench prints a MULTI-REGIME warning on every superbench import, because zone fps differ
  about 8× across zones (e.g. `particles` ~60 fps vs. `geometry` ~500–900 fps, per the Step 1
  scaling table above). It is rigbench's generic multi-regime heuristic reacting to
  superbench's own zone structure, not a defect in the capture — check whether users actually
  see this warning and whether it needs suppressing or rewording for benchmark-mode captures.
- A detached long gamerun (`systemd-run --user`, Task 8) has no explicit guard against idle
  suspend now that `systemd-inhibit` was dropped (Task 4's operator decision) in favor of
  disabling auto-suspend at the OS level on this specific device. A device without that
  OS-level setting could suspend mid-run.
- The Deck is still unreachable (probed 2026-09-23).
- Re-run one gamerun with the committed recipe deployed on the device (`expected_build` and
  `validated_builds` set to `c200703`, `requires_session: desktop`) to exercise those gates
  on hardware — the Task 8 gamerun above ran the pre-Task-9 recipe (`requires_session: any`),
  so this has not yet happened.
