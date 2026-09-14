#!/usr/bin/env bash
# sottr-bench.sh - fully automated Shadow of the Tomb Raider benchmark capture.
# Proven hands-off on the Steam Machine 2026-07-25: applaunch -> (launcher skipped)
# -> keyboard-nav the in-game menu -> R (Run Benchmark) -> flythrough -> results.
# Zero mouse: the mouse-only Feral CEF launcher is skipped via a preference (see
# ONE-TIME SETUP), and everything after is keyboard, which the uinput backend drives.
#
# Result: the game WRITES ITS OWN RESULT FILES - no screenshot, no MangoHud needed.
# Into ~/.local/share/feral-interactive/Shadow of the Tomb Raider/SaveData/ it writes,
# per run:
#   <prefix>_frametimes_<ts>.txt   per-frame "Frame, Time (ms), Delta (ms) , Memory (mb)"
#                                  for all three scenes end to end -> import --format sottr
#   <prefix>_<ts>.txt              a plain-text summary: the game's OWN Average/Min/Max FPS
#                                  and its full settings block (resolution, VSync, every
#                                  quality field) -> the arbiter to cross-check against
#   <prefix>_feral_<scene>_benchmark<ts>.txt   per-SCENE frame_time_ms; do NOT import these,
#                                  they put the level-LOAD time in frame 0 (377405 ms on the
#                                  2026-07-30 capture), which is why the summary's "Min FPS"
#                                  reads 0.0
# CORRECTION (2026-07-30): this header previously claimed "the game's own benchmark writes
# NO file - its on-screen Results panel is the AUTHORITATIVE number". That was FALSE, and it
# cost a full session chasing five broken screenshot/overlay capture routes (spectacle
# core-dumps, KWin ScreenShot2 NoAuthorized, Steam F12 no-op, MangoHud not hooking the Feral
# game through pressure-vessel, gamescope capping game mode at 60fps) for a number that was
# already sitting on disk in plain text. Verified: the summed Delta column of the frametimes
# log reproduces the game's own reported average to 0.01 fps (80.91 vs 80.9).
#
# ONE-TIME SETUP (or restore the cached preferences file to skip it entirely):
#   Launch SOTTR once, in the Feral launcher UNCHECK "Always show this dialog", set the
#   graphics preset, and dismiss the spec-warning. All of that persists in:
#     ~/.local/share/feral-interactive/Shadow of the Tomb Raider/preferences   (XML, ~32KB)
#   Cache that file (recipes/games/cache/sottr-750920-preferences.xml is a copy from this
#   box) and restore it on a fresh machine -> no manual setup. Note: the file records the
#   GPU name in a "SeenSpecificationAlert...<gpu>" key, so on DIFFERENT hardware the spec
#   alert may reappear once (harmless; re-dismiss + re-cache per device model).
#
# REQUIRES on the box: desktop (plasma) session; Steam running + logged in; `rigbench input
#   serve` up with /dev/uinput writable; MangoHud armed via the game's config/extra-
#   environment.sh (scripts/mangohud-capture.sh --feral ... injects it).
set -uo pipefail
APPID=750920
RB="$HOME/rigbench-work/rigbench"
LOGDIR="$HOME/rigbench-work/mangohud-logs"
GAMEDIR="$HOME/.local/share/Steam/steamapps/common/Shadow of the Tomb Raider"
CORP="$HOME/rigbench-corpus/sottr-benchmark"
export XDG_RUNTIME_DIR=/run/user/1000 DISPLAY=:0 WAYLAND_DISPLAY=wayland-0
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus
mkdir -p "$LOGDIR" "$CORP"
key(){ "$RB" input cmd "key:$1" >/dev/null 2>&1; sleep "${2:-0.4}"; }
gpu(){ cat /sys/class/drm/card*/device/gpu_busy_percent 2>/dev/null | head -1; }
say(){ echo "sottr-bench: $*" >&2; }

# --- preflight -------------------------------------------------------------
pgrep -f 'rigbench input serve' >/dev/null || { say "FATAL: 'rigbench input serve' not running"; exit 1; }
[ -w /dev/uinput ] || { say "FATAL: /dev/uinput not writable"; exit 1; }
grep -q 'rigbench mangohud' "$GAMEDIR/config/extra-environment.sh" 2>/dev/null || say "warn: MangoHud not armed in extra-environment.sh (no per-frame log will be written)"
rm -f "$LOGDIR"/*.csv

# --- launch (launcher auto-skipped if the preference dialog is off) --------
say "applaunch $APPID (drop straight to main menu if setup is cached)"
steam -applaunch "$APPID" >/dev/null 2>&1 &
for i in $(seq 1 40); do pgrep -f bin/ShadowOfTheTombRaider >/dev/null && break; sleep 2; done
pgrep -f bin/ShadowOfTheTombRaider >/dev/null || { say "FATAL: game process never started (Steam not logged in?)"; exit 2; }
sleep 10
if pgrep -f FeralCefSubprocess >/dev/null; then
  sleep 15
  if pgrep -f FeralCefSubprocess >/dev/null; then
    say "FATAL: the Feral CEF launcher is showing (mouse-only). The one-time setup isn't applied."
    say "       Uncheck 'Always show this dialog' once, or restore the cached preferences file."
    exit 3
  fi
fi
say "at main menu; letting it settle"; sleep 25

# --- dismiss the Square Enix "servers are currently unavailable" modal ------
# A single keyboard-dismissible dialog, not spam. Escape closes it, and is
# harmless if it never appeared (at the main menu Escape does nothing).
key escape 1.5

# --- main menu -> OPTIONS (deterministic step count from NEW GAME) ----------
# Menu order: CONTINUE, LOAD GAME, NEW GAME, CHALLENGE TOMBS, COMMUNITY HUB,
# OPTIONS, CREDITS, QUIT GAME. On a fresh launch the highlight starts on NEW
# GAME (CONTINUE/LOAD GAME are greyed pre-save), so Down x3 lands on OPTIONS.
#
# The previous "saturate to the bottom, then Up x2" trick MISSED: it landed on
# COMMUNITY HUB, whose Enter opens a Steam web overlay and derails the run. Down
# past the end does NOT reliably stop on QUIT GAME here - greyed items and the
# "SE Membership services disabled" pager at the bottom of the menu shift the
# counts. Step deterministically instead of saturating.
key down 0.3; key down 0.3; key down 0.3        # NEW GAME -> OPTIONS
key enter 1.5

# --- OPTIONS -> DISPLAY AND GRAPHICS (down 3 from the top) -----------------
# Submenu order: AUDIO AND LANGUAGES, GAMEPAD, GAMEPLAY, DISPLAY AND GRAPHICS,
# MOUSE, KEY MAPPING, SQUARE ENIX ACCOUNT. The submenu opens on AUDIO (top).
key down 0.3; key down 0.3; key down 0.3        # -> DISPLAY AND GRAPHICS
key enter 2

# --- Run Benchmark (R hotkey on the Display & Graphics page) ----------------
MARK=$(date +%s); echo "$MARK" > "$HOME/rigbench-work/benchmark-start.epoch"
say "pressing R (RUN BENCHMARK) at $(date +%H:%M:%S)"
key r 3

# --- wait for the flythrough --------------------------------------------------
started=0
for i in $(seq 1 60); do [ "$(gpu)" -ge 85 ] 2>/dev/null && { started=1; break; }; sleep 2; done
[ "$started" = 0 ] && { say "FATAL: benchmark never started (GPU never went busy) - menu nav likely misaligned"; exit 4; }
say "flythrough running; waiting ~170s to the results screen"
sleep 170   # SOTTR Highest @1440p on this box is ~158s; results panel is GPU-busy too, so time it rather than watch GPU

# --- harvest the game's own result files -----------------------------------
# No screenshot, no MangoHud: the game wrote the numbers itself (see header).
SAVEDIR="$HOME/.local/share/feral-interactive/Shadow of the Tomb Raider/SaveData"
ft=$(find "$SAVEDIR" -name '*_frametimes_*.txt' -newermt "@$MARK" -print0 2>/dev/null | xargs -0 ls -t 2>/dev/null | head -1)
if [ -z "$ft" ]; then
  say "FATAL: no *_frametimes_* file newer than this run's start - the benchmark did not complete."
  say "       Look in: $SAVEDIR"
  exit 5
fi
# The summary shares the run's timestamp suffix but omits the '_frametimes' part.
base=$(basename "$ft"); stamp=${base##*_frametimes_}
summary=$(find "$SAVEDIR" -name "*_${stamp}" ! -name '*_frametimes_*' ! -name '*_benchmark*' -print 2>/dev/null | head -1)

cp "$ft" "$CORP/"
[ -n "$summary" ] && cp "$summary" "$CORP/"
say "per-frame log: $CORP/$base ($(($(wc -l < "$ft")-1)) rows)"

if [ -n "$summary" ]; then
  # The game's OWN average - the arbiter every imported number must reconcile
  # with. Ignore its "Min FPS: 0.0": that is the level-load time counted as a
  # frame in the per-scene logs, not a real frame (see header).
  say "the game's own summary says:"
  grep -E 'Average FPS|Max FPS|Num Frames' "$summary" | sed 's/^/    /' >&2
  grep -E '^(FullscreenWidth|FullscreenHeight|VSync|ResolutionModifier|TextureQuality|ShadowQuality|AA|RayTracing|CAS)=' "$summary" | sed 's/^/    /' >&2
else
  say "warn: no summary file found for stamp $stamp - import will have no arbiter to cross-check against"
fi

say "DONE. Import with:"
say "  rigbench import --format sottr --log '$CORP/$base' \\"
say "    --workload sottr --build-id $(grep -oP '(?<=\"buildid\"\s{2}\")[0-9]+' "$HOME/.local/share/Steam/steamapps/appmanifest_$APPID.acf" 2>/dev/null || echo '<buildid>') \\"
say "    --settings resolution=2560x1440,preset=highest,vsync=off,rt=off,upscaler=off --pass <N>"
say "Then CHECK the imported fps_avg against the game's Average FPS above before pushing."
