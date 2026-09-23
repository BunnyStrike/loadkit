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
### 1. MangoHud cross-check (avg within 1 %, p99 within 5 %)
### 2. Reproducibility (5 passes, per-zone CV < 2 %)
### 3. Zones do what they claim
### 4. Scaling + no frame cap
### Verdict
