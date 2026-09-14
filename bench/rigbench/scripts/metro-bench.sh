#!/usr/bin/env bash
# metro-bench.sh [preset] - run the Metro Exodus EE benchmark end-to-end and
# print the result CSV path. Metro's benchmark is GUI-driven (a .NET WinForms
# launcher; there is NO headless path - the direct -benchmark launch BugTraps
# even with a registry preset), so this drives that GUI with xdotool. It MUST
# run ON the box, in a DESKTOP (plasma) session - the GUI cannot create a window
# under gamescope, and xdotool/spectacle target the box's own session.
#
# Robustness (v3, 2026-07-30): auto-clears the 4A "BadQuit" safe-mode marker before
# every launch (no more "start in safe mode?" doom loop); launches the GUI+game
# DETACHED (setsid) so they survive this script's / the ssh session's exit; polls
# up to ~10 min for the result (a slow "THE TAIGA" load at high settings / cold
# shader cache outran the old 4-min window) and only treats the game as exited after
# sustained absence. Proton is overridable: PROTON_DIR="…/Proton - Experimental"
# metro-bench.sh to retry a benchmark that regressed under the default Proton 10.0.
# NOT YET wired: 4K + vsync-off (the run uses whatever resolution/vsync the GUI
# defaults to — 1080p on 2026-07-24); setting those needs on-box discovery of where
# Metro EE stores them (registry vs cfg), a TODO for the next on-hardware session.
#
# Robustness (v2): re-activates+raises the benchmark window before EVERY click
# (survives another app - e.g. a browser - stealing focus), dismisses dialogs by
# keyboard on the focused dialog window (RTX/DLSS override = Yes/Return; "safe
# mode?" = No/Right+Return), and detects completion by a NEW timestamped result
# dir appearing (not merely the process exiting), retrying the Run flow once if
# the first attempt produces nothing. Saves step screenshots to /tmp/mb-*.png.
#
# On an AMD GPU the game FORCES RT+DLSS off (the warning we accept); label any
# resulting bundle honestly, e.g. --settings preset=extreme,rt=off,dlss=off.
#
# Usage (on the box): ~/rigbench-work/metro-bench.sh [Extreme|Ultra|High]
set -uo pipefail

PRESET="${1:-Extreme}"
STEAM=/home/deck/.local/share/Steam
APPID=1449560
GAME="$STEAM/steamapps/common/Metro Exodus Enhanced Edition"
PFX="$STEAM/steamapps/compatdata/$APPID/pfx"
BENCHDIR="$PFX/drive_c/users/steamuser/Documents/4A Games/METRO EXODUS ENHANCED/Benchmark"

export XDG_RUNTIME_DIR=/run/user/1000
export DISPLAY=:0
XAUTH=$(pgrep -ax kwin_wayland | grep -oE '/run/user/1000/xauth[^ ]*' | head -1)
export XAUTHORITY="${XAUTH:-/run/user/1000/xauthority}"
export WAYLAND_DISPLAY=wayland-0
export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/1000/bus"

log()  { echo "metro-bench: $*" >&2; }
shot() { spectacle -b -n -f -o "/tmp/mb-$1.png" >/dev/null 2>&1 || true; }

# --- guards -------------------------------------------------------------------
if ! pgrep -x kwin_wayland >/dev/null 2>&1 && ! pgrep -x kwin_x11 >/dev/null 2>&1; then
  log "NOT in a desktop session (kwin not running). Run 'box-mode.sh desktop' first."
  exit 3
fi
command -v xdotool >/dev/null 2>&1 || { log "xdotool not installed on the box"; exit 3; }

newest_dir() { ls -1t "$BENCHDIR" 2>/dev/null | head -1; }
BASELINE_DIR="$(newest_dir)"

# --- launch the benchmark GUI via the game's Proton prefix --------------------
export STEAM_COMPAT_DATA_PATH="$STEAM/steamapps/compatdata/$APPID"
export STEAM_COMPAT_CLIENT_INSTALL_PATH="$STEAM"
export STEAM_COMPAT_APP_ID=$APPID SteamAppId=$APPID SteamGameId=$APPID
RT="$STEAM/steamapps/common/SteamLinuxRuntime_sniper/_v2-entry-point"
# Proton version is OVERRIDABLE via env PROTON_DIR so a regressed benchmark can be
# retried on a different Proton without editing this script. The 2026-07-24 capture
# used Proton 10.0; if a game/Proton update breaks benchmark completion, retry e.g.
#   PROTON_DIR="$STEAM/steamapps/common/Proton - Experimental" metro-bench.sh
# or a GE build under compatibilitytools.d. WINESERVER is derived from the same dir
# so clear_badquit talks to the matching wine.
PROTON_DIR="${PROTON_DIR:-$STEAM/steamapps/common/Proton 10.0}"
PROTON="$PROTON_DIR/proton"
WINESERVER="$PROTON_DIR/files/bin/wineserver"

pkill -9 -f Benchmark.exe 2>/dev/null; pkill -9 -f MetroExodus.exe 2>/dev/null; sleep 1

# Clear the 4A "BadQuit" crash marker BEFORE launching so the game does NOT open
# the "previous launch was unsuccessful - start in safe mode?" dialog. A stuck 1
# (set on every launch, cleared to 0 only on a clean exit) from an earlier crash
# creates a safe-mode doom loop that blocks the benchmark (observed 2026-07-29).
# Stop the prefix's wineserver first so the user.reg edit persists, then zero the
# marker. Harmless if already 0 / absent.
clear_badquit() {
  WINEPREFIX="$PFX" "$WINESERVER" -k >/dev/null 2>&1
  pkill -9 wineserver 2>/dev/null; sleep 1
  sed -i 's/"BadQuit"=dword:00000001/"BadQuit"=dword:00000000/' "$PFX/user.reg" 2>/dev/null
}
log "clearing BadQuit safe-mode marker ..."
clear_badquit

log "launching Benchmark.exe GUI (preset=$PRESET) ..."
# setsid detaches the GUI+game into their own session so they SURVIVE this script's
# exit / the ssh connection closing (a plain `&` child gets SIGHUP'd when the ssh
# session ends, which killed the benchmark mid-load on 2026-07-29).
setsid bash -c 'cd "$1" && "$2" --verb=waitforexitandrun -- "$3" waitforexitandrun "$1/Benchmark.exe"' \
  _ "$GAME" "$RT" "$PROTON" >/tmp/metro-gui.out 2>&1 &

# --- helpers (defined before use) --------------------------------------------
gui_wid() { xdotool search --name 'METRO EXODUS' 2>/dev/null | head -1; }

# Minimize ALL windows DETERMINISTICALLY via a KWin script (sets w.minimized=true
# on every window). This is the only reliable way to clear a native-Wayland
# window (e.g. a browser) covering the benchmark GUI: xdotool is X11/XWayland and
# cannot see or lower a Wayland client, and the kglobalaccel "Show Desktop" action
# is a TOGGLE (its direction depends on the current state, so it can restore the
# very window we wanted gone). This sets minimized=true unconditionally, then
# focus_gui un-minimizes just the (XWayland) GUI. Requires DBUS_SESSION_BUS_ADDRESS.
clear_desktop() {
  local q="qdbus6"; command -v qdbus6 >/dev/null 2>&1 || q="qdbus"
  command -v "$q" >/dev/null 2>&1 || { log "WARNING: no qdbus - a covering window may block the GUI"; return 1; }
  # Minimize every window EXCEPT the Metro benchmark GUI, and make that GUI the
  # active window - all inside KWin, so the GUI is never minimized/un-minimized
  # (which left it un-focusable for synthetic clicks) and ends up focused+raised.
  cat > /tmp/rigbench-kwin-min.js <<'JS'
workspace.windowList().forEach(function(w){
  try {
    if (w.caption && w.caption.indexOf('METRO EXODUS') !== -1) {
      w.minimized = false;
      workspace.activeWindow = w;
    } else if (w.minimizable) {
      w.minimized = true;
    }
  } catch(e){}
});
JS
  local id
  id=$("$q" org.kde.KWin /Scripting org.kde.kwin.Scripting.loadScript /tmp/rigbench-kwin-min.js 2>/dev/null)
  if [ -n "$id" ]; then
    "$q" org.kde.KWin "/Scripting/Script$id" org.kde.kwin.Script.run  >/dev/null 2>&1
    sleep 0.5
    "$q" org.kde.KWin "/Scripting/Script$id" org.kde.kwin.Script.stop >/dev/null 2>&1
    sleep 1
    return 0
  fi
  log "WARNING: KWin minimize-all script failed to load - a covering window may block the GUI"
  return 1
}

RB="$HOME/rigbench-work/rigbench"
# Screen geometry for the pixel -> normalized (0..32767) mapping the uinput
# pointer uses. xdotool can READ geometry fine (it only can't reliably CLICK
# under kwin-wayland), so use it to size the mapping.
read -r SCREEN_W SCREEN_H < <(xdotool getdisplaygeometry 2>/dev/null); : "${SCREEN_W:=3840}"; : "${SCREEN_H:=2160}"

focus_gui() { xdotool windowactivate --sync "$WID" 2>/dev/null; xdotool windowraise "$WID" 2>/dev/null; sleep 0.5; }

# click_abs PX PY: move the uinput pointer to screen pixel (PX,PY) and left-click.
# Uses rigbench's uinput mouse, which moves the REAL wayland pointer - xdotool
# (X11/XTEST) cannot click an XWayland GUI under kwin-wayland (verified 2026-07-24;
# the X pointer and the wayland pointer are separate). Requires `rigbench input
# serve` already running.
click_abs() {
  local nx=$(( $1 * 32767 / SCREEN_W )) ny=$(( $2 * 32767 / SCREEN_H ))
  "$RB" input cmd mouse:"$nx","$ny" wait:150 click >/dev/null 2>&1
  sleep 0.3
}
click_rel() { focus_gui; eval "$(xdotool getwindowgeometry --shell "$WID")"; click_abs $((X + $1)) $((Y + $2)); }

# --- find the GUI window ------------------------------------------------------
WID=""
for _ in $(seq 1 40); do WID="$(gui_wid)"; [ -n "$WID" ] && break; sleep 1; done
[ -z "$WID" ] && { log "benchmark GUI window never appeared (see /tmp/metro-gui.out)"; exit 4; }
sleep 3

# Clear any covering window (browser, etc.) ONCE, then the GUI is un-minimized
# and raised by focus_gui before each click.
log "clearing desktop (KWin Show Desktop) so nothing covers the GUI"
clear_desktop
focus_gui

eval "$(xdotool getwindowgeometry --shell "$WID")"
log "GUI window ${WIDTH}x${HEIGHT} at ${X},${Y}"
if [ "${WIDTH:-0}" -lt 500 ] || [ "${WIDTH:-0}" -gt 800 ]; then
  log "WARNING: GUI window width $WIDTH is outside the calibrated ~597 - click offsets may be off."
fi

# Preset list rows (topmost = Extreme). Offsets calibrated on a 597x391 window.
case "$PRESET" in
  Ultra) PRESET_DY=101 ;;
  High)  PRESET_DY=123 ;;
  *)     PRESET_DY=79  ;;  # Extreme (default/topmost)
esac

# check_dialog NAME FX FY: if a window titled NAME is up RIGHT NOW, click the
# button at FRACTIONAL position (FX,FY) of THAT dialog's own geometry (robust to
# where it centers). Single check, no internal poll - the caller loops. xdotool
# reads geometry fine under kwin-wayland; only the CLICK goes through the uinput
# mouse. Returns 0 if it found + clicked one.
check_dialog() {
  local pat="$1" fx="$2" fy="$3" dwid geom dX dY dW dH px py
  dwid=$(xdotool search --name "$pat" 2>/dev/null | head -1)
  [ -z "$dwid" ] && return 1
  # Activate/raise the dialog first - like focus_gui does for the main window. A
  # click only registers on a focused window under kwin-wayland (the preset click
  # works because click_rel activates the GUI; a dialog click that skipped this
  # landed on an unfocused window and did nothing).
  xdotool windowactivate --sync "$dwid" 2>/dev/null; xdotool windowraise "$dwid" 2>/dev/null; sleep 0.3
  geom=$(xdotool getwindowgeometry --shell "$dwid" 2>/dev/null)
  dX=$(printf '%s\n' "$geom" | sed -n 's/^X=//p')
  dY=$(printf '%s\n' "$geom" | sed -n 's/^Y=//p')
  dW=$(printf '%s\n' "$geom" | sed -n 's/^WIDTH=//p')
  dH=$(printf '%s\n' "$geom" | sed -n 's/^HEIGHT=//p')
  px=$(awk "BEGIN{printf \"%d\", $dX + $fx*$dW}")
  py=$(awk "BEGIN{printf \"%d\", $dY + $fy*$dH}")
  log "dismissing '$pat' @${dX},${dY} ${dW}x${dH} -> click ($px,$py)"
  click_abs "$px" "$py"
  return 0
}

run_once() {
  log "selecting preset $PRESET"
  click_rel 165 "$PRESET_DY"; sleep 1
  shot preset
  log "clicking Run"
  click_rel 459 365; sleep 2
  shot after-run
  # Dialog loop. BOTH dialogs are titled "Warning", so we distinguish them by
  # their OWNING PROCESS - and they take DIFFERENT input:
  #   * RTX/DLSS override (owned by Benchmark.exe, before the game launches):
  #     it is a GUI dialog -> click Yes with the uinput MOUSE.
  #   * "previous launch unsuccessful / safe mode?" (owned by MetroExodus.exe,
  #     after the game launches): it is a game Win32 dialog that IGNORES the
  #     mouse but takes the uinput KEYBOARD -> Right (to No) + Enter.
  # A 'Warning' up WHILE MetroExodus.exe runs is the safe-mode one. Loop ~80s,
  # stopping as soon as a NEW result dir appears (benchmark started writing).
  local i
  for i in $(seq 1 40); do
    if xdotool search --name 'Warning' 2>/dev/null | grep -q .; then
      if pgrep -f MetroExodus.exe >/dev/null 2>&1; then
        log "safe-mode dialog (game) -> keyboard No (Right, Enter)"
        "$RB" input cmd key:right wait:300 key:enter >/dev/null 2>&1
        sleep 1
      else
        check_dialog 'Warning' 0.40 0.78 && log "RTX/DLSS override (GUI) -> mouse Yes"
        sleep 1
      fi
    fi
    if [ "$(newest_dir)" != "$BASELINE_DIR" ]; then
      log "benchmark result dir appeared - run underway"
      return 0
    fi
    sleep 2
  done
  log "dialog loop timed out without a new result dir"
}

# --- attempt the run, detect a NEW result dir, retry once ---------------------
for attempt in 1 2; do
  log "run attempt $attempt"
  run_once
  # wait for the game to start
  for _ in $(seq 1 40); do pgrep -f MetroExodus.exe >/dev/null && break; sleep 1; done
  # Poll up to ~10 min for a NEW result dir (or the game dying without one).
  # 4 min was too short: loading the benchmark level ("THE TAIGA") at high
  # settings / cold shader cache can take several minutes before the flythrough
  # even starts (observed 2026-07-29). A single pgrep miss no longer counts as
  # "exited" - a slow load or a momentarily-renamed process would false-trigger;
  # require GONE_LIMIT consecutive misses (~15s) before concluding the game died.
  NEWDIR=""; gone=0; GONE_LIMIT=3
  for _ in $(seq 1 120); do
    cur="$(newest_dir)"
    if [ -n "$cur" ] && [ "$cur" != "$BASELINE_DIR" ]; then NEWDIR="$cur"; break; fi
    if pgrep -f MetroExodus.exe >/dev/null 2>&1; then
      gone=0
    else
      gone=$((gone + 1))
      if [ "$gone" -ge "$GONE_LIMIT" ]; then
        # sustained absence: give the writer a beat, then re-check for a result
        sleep 3; cur="$(newest_dir)"
        if [ -n "$cur" ] && [ "$cur" != "$BASELINE_DIR" ]; then NEWDIR="$cur"; break; fi
        log "game exited with no new result dir on attempt $attempt"
        shot failed-$attempt
        break
      fi
    fi
    sleep 5
  done
  [ -n "$NEWDIR" ] && break
  # retry: the GUI may still be up (dialog handling raced). Re-find it.
  WID="$(gui_wid)"
  [ -z "$WID" ] && { log "GUI gone; cannot retry"; break; }
done

# --- report -------------------------------------------------------------------
CSV=""
[ -n "${NEWDIR:-}" ] && CSV=$(find "$BENCHDIR/$NEWDIR" -name res_csv.csv 2>/dev/null | head -1)
if [ -z "$CSV" ]; then
  log "FAILED: no new benchmark result produced (baseline dir still newest: $BASELINE_DIR). See /tmp/mb-*.png."
  exit 5
fi
log "SUCCESS. import with: rigbench import --format metro-exodus --log '$CSV' --workload metro-exodus --settings preset=$(echo "$PRESET" | tr 'A-Z' 'a-z'),rt=off,dlss=off"
echo "RESULT_CSV=$CSV"
