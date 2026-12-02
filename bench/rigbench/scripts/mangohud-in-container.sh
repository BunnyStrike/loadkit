#!/usr/bin/env bash
# mangohud-in-container.sh - make MangoHud hook games that run inside Steam's
# pressure-vessel container (Steam Linux Runtime / every Proton title).
#
# THE PROBLEM (diagnosed + fixed 2026-07-30, Steam Machine)
# Steam runs games inside a pressure-vessel container with its OWN /usr. The host's
# MangoHud implicit layer lives at /usr/share/vulkan/implicit_layer.d/MangoHud.x86_64.json
# and points at the host /usr/lib/libMangoHud.so - NEITHER path exists inside the
# container, so the loader cannot enable a layer it cannot see. Symptom: MANGOHUD=1 is
# in the game's environment, no overlay appears, no CSV is written, and
# `grep -ci mangohud /proc/<pid>/maps` is 0. Any on-screen FPS counter you DO see is the
# game's own (e.g. Feral's "Feral3D"), which is easy to mistake for MangoHud working.
#
# THE FIX
# pressure-vessel bind-mounts $HOME into the container unchanged, and the Vulkan loader
# inside the container still reads $XDG_DATA_HOME/vulkan/implicit_layer.d. So a layer JSON
# placed in ~/.local/share/vulkan/implicit_layer.d whose "library_path" is an ABSOLUTE path
# under $HOME resolves identically on both sides of the container boundary. That is exactly
# how Steam's own overlay layer gets in (steamoverlay_x86_64.json -> /home/<user>/.local/
# share/Steam/ubuntu12_64/steamoverlayvulkanlayer.so), so we are using the same door.
#
# WHY NOT PRESSURE_VESSEL_IMPORT_VULKAN_LAYERS=1
# That imports EVERY host implicit layer (here: gamescope_wsi, MESA anti_lag,
# MESA device_select) into the container, and broke SOTTR's rendering outright on this box
# (GPU 0%, no window). It also has to be set in STEAM's environment before the container
# starts - i.e. a Steam launch option, which on this box comes BACK from Steam Cloud after
# you delete it. This approach needs no launch option and no Steam restart.
#
# SAFETY: the layer keeps MangoHud's own `enable_environment: MANGOHUD=1`, so it is INERT
# for normal play and only activates for a run that explicitly asks for it. Verified both
# ways (0 maps without MANGOHUD=1, 5 with).
#
# NOTE FIRST, THOUGH: many benchmarks write their own result files (SOTTR, Metro, Cyberpunk,
# Alien: Isolation all do). `find` the game's data dir for files newer than the run BEFORE
# reaching for MangoHud - see the findings log "SOTTR". MangoHud is for titles that DON'T self-report.
#
# Usage (runs ON the box):
#   mangohud-in-container.sh install     # stage lib + layer JSON (idempotent)
#   mangohud-in-container.sh status      # report what is installed
#   mangohud-in-container.sh test        # prove it hooks INSIDE the container (vkcube)
#   mangohud-in-container.sh uninstall   # remove the layer JSON (leaves the staged lib)
set -uo pipefail

LIBDIR="$HOME/rigbench-work/mangohud-lib"
LAYERDIR="$HOME/.local/share/vulkan/implicit_layer.d"
LAYER="$LAYERDIR/MangoHud.rigbench.x86_64.json"
HOST_LAYER=/usr/share/vulkan/implicit_layer.d/MangoHud.x86_64.json
HOST_LIB=/usr/lib/libMangoHud.so
SLR="$HOME/.local/share/Steam/steamapps/common/SteamLinuxRuntime_sniper"
say() { echo "mangohud-in-container: $*" >&2; }

do_install() {
  [ -f "$HOST_LIB" ]   || { say "FATAL: $HOST_LIB missing - install the host mangohud package"; exit 2; }
  [ -f "$HOST_LAYER" ] || { say "FATAL: $HOST_LAYER missing"; exit 2; }
  mkdir -p "$LIBDIR" "$LAYERDIR"
  # Copy rather than symlink: a symlink into /usr/lib would dangle inside the container.
  cp -f "$HOST_LIB" "$LIBDIR/" || exit 2
  [ -f /usr/lib/libMangoHud_shim.so ] && cp -f /usr/lib/libMangoHud_shim.so "$LIBDIR/"
  # Rewrite only library_path; keep name/enable_environment/disable_environment verbatim so
  # the layer stays opt-in and MangoHud's own env contract is unchanged.
  sed "s#\"library_path\": \"$HOST_LIB\"#\"library_path\": \"$LIBDIR/libMangoHud.so\"#" \
    "$HOST_LAYER" > "$LAYER" || exit 2
  grep -q "$LIBDIR/libMangoHud.so" "$LAYER" || {
    say "FATAL: library_path rewrite did not match - host JSON format changed; fix the sed"; exit 3; }
  say "installed: $LAYER -> $LIBDIR/libMangoHud.so"
  say "run a game with MANGOHUD=1 (+ MANGOHUD_CONFIG) to activate it."
}

do_status() {
  echo "layer JSON : $([ -f "$LAYER" ] && echo "$LAYER" || echo 'NOT INSTALLED')"
  [ -f "$LAYER" ] && grep -E '"(name|library_path)"' "$LAYER" | sed 's/^/             /'
  echo "staged lib : $([ -f "$LIBDIR/libMangoHud.so" ] && ls -la "$LIBDIR/libMangoHud.so" || echo 'MISSING')"
  echo "host pkg   : $(pacman -Q mangohud 2>/dev/null || echo 'not packaged')"
  echo "sniper SLR : $([ -x "$SLR/run" ] && echo "$SLR/run" || echo 'NOT FOUND (test will be skipped)')"
}

# The real proof: run a Vulkan app INSIDE the container and look for libMangoHud in its
# maps. The sniper runtime ships vkcube, so this needs nothing extra. Checking on the HOST
# proves nothing - the host layer always worked; the container is the thing that was broken.
do_test() {
  [ -x "$SLR/run" ] || { say "FATAL: $SLR/run not found"; exit 2; }
  local out; out="$HOME/rigbench-work/mangohud-selftest"
  rm -rf "$out"; mkdir -p "$out"
  export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/1000}
  export DISPLAY=${DISPLAY:-:0} WAYLAND_DISPLAY=${WAYLAND_DISPLAY:-wayland-0}
  [ -n "${XAUTHORITY:-}" ] || XAUTHORITY=$(pgrep -a -x Xwayland | grep -oE '/run/user/[0-9]+/xauth_[A-Za-z0-9]+' | head -1)
  export XAUTHORITY
  export MANGOHUD=1 MANGOHUD_CONFIG="output_folder=$out,log_interval=0,autostart_log=1,fps_limit=0"
  say "running vkcube inside the sniper container ..."
  local maps
  maps=$("$SLR"/run -- sh -c 'vkcube >/dev/null 2>&1 & p=$!; sleep 8; grep -ci mangohud /proc/$p/maps 2>/dev/null; kill $p 2>/dev/null' 2>/dev/null | tail -1)
  sleep 2
  local csv; csv=$(ls "$out"/*.csv 2>/dev/null | head -1)
  echo "  libMangoHud mappings in the in-container process : ${maps:-0}   (want > 0)"
  echo "  CSV written                                      : ${csv:-NONE}"
  if [ "${maps:-0}" -gt 0 ] && [ -n "$csv" ]; then say "PASS - MangoHud hooks inside the container"; return 0; fi
  say "FAIL - still not hooking inside the container"; return 1
}

case "${1:-}" in
  install)   do_install ;;
  status)    do_status ;;
  test)      do_test ;;
  uninstall) rm -f "$LAYER" && say "removed $LAYER (staged lib kept in $LIBDIR)" ;;
  *) echo "usage: $0 <install|status|test|uninstall>" >&2; exit 2 ;;
esac
