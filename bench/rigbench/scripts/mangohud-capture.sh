#!/usr/bin/env bash
# mangohud-capture.sh - run a Steam game with MangoHud frame logging so a
# benchmark yields a per-frame frametime CSV importable via
# `rigbench import --format mangohud`. This is the capture path for benchmarks
# that show results ON-SCREEN but write NO result file (e.g. Shadow of the Tomb
# Raider - see the findings log "SOTTR benchmark result = ON-SCREEN ONLY"). Pair with a
# screenshot of the result screen for the aggregate cross-check.
#
# MangoHud's toggle_logging KEYBIND does NOT reach MangoHud under kwin-wayland
# (no X grab; verified 2026-07-24). So instead we log the WHOLE session with
# autostart_log=1 (proven to work), watch GPU-busy% from outside to time the
# benchmark flythrough, and SLICE the log to that window using the CSV's own
# filename timestamp for alignment (no fragile wall-clock math). The result is a
# clean benchmark-only CSV plus the raw whole-session log.
#
# Runs ON the box, in a DESKTOP session (a native Feral game's home; keep Steam
# in NORMAL desktop mode, NOT Big Picture, or the launch flips to game mode).
#
# Usage:
#   mangohud-capture.sh <appid> [--feral <gamedir>]
#     --feral <dir>  inject MangoHud into the Feral game's config/extra-environment.sh
#                    (the launcher sources it, so it reliably reaches the game binary).
#                    Without it, MangoHud env is set on the steam -applaunch process.
# Example (SOTTR): run this, then drive the Feral launcher -> PLAY -> Options ->
#   Run Benchmark; the script auto-detects the flythrough and slices the log.
#   mangohud-capture.sh 750920 --feral "$HOME/.local/share/Steam/steamapps/common/Shadow of the Tomb Raider"
set -uo pipefail

APPID="${1:?usage: mangohud-capture.sh <appid> [--feral <gamedir>]}"; shift || true
FERAL_DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --feral) FERAL_DIR="$2"; shift 2 ;;
    *) echo "mangohud-capture: unknown arg $1" >&2; exit 2 ;;
  esac
done

LOGDIR="$HOME/rigbench-work/mangohud-logs"
mkdir -p "$LOGDIR"
export XDG_RUNTIME_DIR=/run/user/1000 DISPLAY=:0 WAYLAND_DISPLAY=wayland-0
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus
log(){ echo "mangohud-capture: $*" >&2; }

# log_interval=0 = log EVERY frame (per-frame frametimes - mandatory for accurate
# 1%/0.1% lows; the findings log "MangoHud log format"). autostart_log=1 begins logging
# ~1s after the game starts and logs the whole session until it exits.
MHCONFIG="output_folder=$LOGDIR,log_interval=0,autostart_log=1,fps_limit=0"

# --- arm MangoHud logging on the game --------------------------------------
if [ -n "$FERAL_DIR" ]; then
  EE="$FERAL_DIR/config/extra-environment.sh"
  [ -f "$EE" ] || { log "no $EE - is this a Feral game dir?"; exit 3; }
  [ -f "$EE.rigbak" ] || cp "$EE" "$EE.rigbak"
  sed -i '/# >>> rigbench mangohud/,/# <<< rigbench mangohud/d' "$EE"   # idempotent
  cat >> "$EE" <<EOF
# >>> rigbench mangohud
export MANGOHUD=1
export MANGOHUD_CONFIG="$MHCONFIG"
# <<< rigbench mangohud
EOF
  log "injected MangoHud logging into $EE (backup: $EE.rigbak)"
else
  export MANGOHUD=1 MANGOHUD_CONFIG="$MHCONFIG"
  log "MangoHud env set on this launch (non-Feral)"
fi

gpu_busy(){ cat /sys/class/drm/card*/device/gpu_busy_percent 2>/dev/null | head -1; }

# --- launch + watch GPU to bound the benchmark flythrough -------------------
log "logs -> $LOGDIR ; launching appid $APPID (drive to Options -> Run Benchmark)"
steam -applaunch "$APPID" >/dev/null 2>&1 &

# Benchmark window in EPOCH seconds. Arm when GPU sustains HIGH (flythrough),
# close after it stays LOW (results screen).
START_EPOCH=0; END_EPOCH=0; state=idle; low=0; high=0
log "watching GPU-busy (benchmark = sustained >=85%; ends after ~6s <40%)"
for _ in $(seq 1 900); do   # up to ~30 min of waiting/running
  g=$(gpu_busy); [ -z "$g" ] && { sleep 2; continue; }
  now=$(date +%s)
  if [ "$state" = idle ]; then
    if [ "$g" -ge 85 ]; then high=$((high+1)); else high=0; fi
    if [ "$high" -ge 2 ]; then START_EPOCH=$((now-4)); state=running; low=0; log "benchmark started (~$(date -d @$START_EPOCH +%H:%M:%S))"; fi
  elif [ "$state" = running ]; then
    if [ "$g" -lt 40 ]; then low=$((low+1)); else low=0; fi
    if [ "$low" -ge 3 ]; then END_EPOCH=$((now-4)); log "benchmark ended (~$(date -d @$END_EPOCH +%H:%M:%S))"; break; fi
  fi
  sleep 2
done
[ "$START_EPOCH" = 0 ] && { log "no benchmark GPU-spike detected - did the flythrough run?"; exit 5; }
[ "$END_EPOCH" = 0 ] && END_EPOCH=$(date +%s)

# --- find the log + slice it to the benchmark window ------------------------
CSV=$(ls -1t "$LOGDIR"/*_*.csv 2>/dev/null | grep -v _summary | head -1)
[ -z "$CSV" ] && { log "no MangoHud CSV in $LOGDIR"; exit 5; }
log "raw whole-session log: $CSV"

# The CSV filename encodes the log START time: <app>_YYYY-MM-DD_HH-MM-SS.csv.
BASE=$(basename "$CSV" .csv)
DT=$(echo "$BASE" | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{2}-[0-9]{2}-[0-9]{2}$')
LOGSTART_EPOCH=$(date -d "$(echo "$DT" | sed 's/_/ /; s/\(..\)-\(..\)-\(..\)$/\1:\2:\3/')" +%s 2>/dev/null || echo 0)
[ "$LOGSTART_EPOCH" = 0 ] && { log "could not parse log start from filename; import the raw log by hand"; echo "RAW_LOG=$CSV"; exit 0; }

# elapsed column (last field) is ns since log start. Keep header rows + frames
# whose elapsed falls in [START-LOGSTART, END-LOGSTART], trimmed 2s at each edge.
S_NS=$(( (START_EPOCH - LOGSTART_EPOCH + 2) * 1000000000 ))
E_NS=$(( (END_EPOCH   - LOGSTART_EPOCH - 2) * 1000000000 ))
[ "$S_NS" -lt 0 ] && S_NS=0
OUT="${CSV%.csv}_benchmark.csv"
awk -F',' -v s="$S_NS" -v e="$E_NS" '
  NR<=3 { print; next }                        # MangoHud header block: 2 system-info lines + the frame-column header
  { el=$NF+0; if (el>=s && el<=e) print }      # data rows: elapsed(ns) is the last column
' "$CSV" > "$OUT"
FRAMES=$(( $(wc -l < "$OUT") - 3 ))
log "SLICED benchmark log: $OUT  (~$FRAMES frames)"
log "cross-check the frame count/avg against the result-screen screenshot."
echo "import with: rigbench import --format mangohud --log '$OUT' --workload $APPID --settings <preset=...,resolution=...>"
echo "RESULT_LOG=$OUT"
echo "RAW_LOG=$CSV"
