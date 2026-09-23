# superbench — hardware validation (spec §8.4)

A build goes into `validated_builds` (rigbench/recipes/games/superbench.yaml) only if every
check below passes on that exact build.

## Steam Machine — build c200703

- Device: SteamOS 3.8.27, AMD Steam Machine (RADV NAVI33), Vulkan 1.4.350 (radv), HDMI-A-0 output, gamescope 3440x1440 @ 59.94 Hz (probed 2026-09-23)
- Engine: 4.7.2.stable.official.ed1daf0bf

### Session

**Status: BLOCKED — decision not reached.** Both attempts failed before the harness could
produce a measurable lap. Neither failure reflects a Game-Mode-vs-Desktop-Mode capability
difference; both trace to the same root cause: a plain SSH login on this device is not part
of the active graphical session's authentication context, so it can neither hold a
`systemd-inhibit` lock nor talk to the X server as that session's user.

**Pre-flight (both attempts):** `ssh steammachine "pgrep -fa 'rigbench|steamapps/common'"`
printed nothing before each attempt, confirming nothing else was benchmarking.

**Tooling fix applied first:** `superbench/tools/device_bench.sh`, run verbatim as given,
failed immediately with `bash: line 2: $4: unbound variable` for every plain (non
`--mangohud`) invocation. Cause: `ssh` re-joins argv into a single string for the remote
shell to re-parse, and drops a trailing *empty* argument in that process, so the empty
`MANGOHUD_FLAG` never reaches the remote script's `$4` under `set -u`. Fixed by sending a
non-empty sentinel (`none`) instead of `""` when `--mangohud` is omitted; the remote side
still only ever compares it against the literal `--mangohud`. See commit for
`superbench/tools/device_bench.sh`. This is a pre-existing bug in the Task 3 tool, not a
session-mode result, and was required before either attempt below could run at all.

#### Step 1: Game Mode attempt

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

**Per the brief's table: `rc≠0` → "fails". Recorded verbatim above.**

#### Step 2: Desktop Mode attempt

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

**Per the brief's table: `rc≠0` → "fails". Recorded verbatim above.**

### Decision

Both attempts: **fails | fails → BLOCKED.** Neither Game Mode nor Desktop Mode could be
exercised as specified; both failures are pre-harness, session/auth-plumbing failures
(`systemd-inhibit` polkit authorization, and X11 `Xauthority` discovery) rather than evidence
about which session type the benchmark itself can run under. No primary rung has been
selected. `~/superbench-run/set-mode.sh` (X11, non-functional as committed) is left in place
on the device for the operator to inspect or fix.

**Device left in Desktop Mode** (not switched back to Game Mode — see report: the "switch
back to Game Mode" instruction applies only when the decision is `game`, which it is not).

### Switch cost (operator decision 2026-09-23: cut switch cost; ≤ 3× lap median)
### 1. MangoHud cross-check (avg within 1 %, p99 within 5 %)
### 2. Reproducibility (5 passes, per-zone CV < 2 %)
### 3. Zones do what they claim
### 4. Scaling + no frame cap
### Verdict
