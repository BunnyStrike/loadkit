#!/usr/bin/env bash
# collect-fixtures-linux.sh - gather everything rigbench needs from a Linux machine
# before any parser is written.
#
# Run this on the device under test. It captures REAL logs and REAL sysfs contents,
# then tars them up. Nothing here is guessed; the whole point is that rigbench's
# parsers get written against what your hardware actually emits.
#
#   ./collect-fixtures-linux.sh                 # uses vkcube as the workload
#   ./collect-fixtures-linux.sh 'some-command'  # uses your command instead
#
# Safe to run as a normal user. Never needs root. Touches nothing outside its
# own output directory.

set -u

WORKLOAD="${1:-vkcube}"
CAPTURE_SECONDS=60
OUT_ROOT="${HOME}/rigbench-fixtures"
STAMP="$(hostname -s 2>/dev/null || echo host)-$(date +%Y%m%d-%H%M%S)"
OUT="${OUT_ROOT}/${STAMP}"
NOTES="${OUT}/the findings log-raw.md"

mkdir -p "${OUT}/mangohud" "${OUT}/sysfs/proc" "${OUT}/sysfs/sys/class/dmi/id"

say()  { printf '\n\033[1m== %s\033[0m\n' "$*"; }
note() { printf '%s\n' "$*" >> "${NOTES}"; }
have() { command -v "$1" >/dev/null 2>&1; }

note "# rigbench fixture capture"
note ""
note "- when: $(date -Iseconds)"
note "- host: $(hostname 2>/dev/null || echo unknown)"
note "- workload: \`${WORKLOAD}\`"
note ""

# ---------------------------------------------------------------- 1. identity

say "1/6  Machine identity"

note "## Machine"
note ""
note '```'
{
  echo "kernel:  $(uname -r)"
  echo "arch:    $(uname -m)"
  [ -r /etc/os-release ] && . /etc/os-release && echo "distro:  ${PRETTY_NAME:-${ID:-unknown}}"
  echo "cpu:     $(awk -F': ' '/model name/{print $2; exit}' /proc/cpuinfo 2>/dev/null)"
  echo "memory:  $(awk '/MemTotal/{printf "%.1f GB\n", $2/1048576}' /proc/meminfo 2>/dev/null)"
} 2>&1 | tee -a "${NOTES}"
note '```'
note ""

# Raw files rigbench's device fingerprint parses. Copied verbatim.
cp /proc/cpuinfo /proc/meminfo "${OUT}/sysfs/proc/" 2>/dev/null
for f in board_vendor board_name product_name sys_vendor product_family; do
  cp "/sys/class/dmi/id/${f}" "${OUT}/sysfs/sys/class/dmi/id/" 2>/dev/null
done
uname -r > "${OUT}/sysfs/kernel.txt"
cat /etc/os-release > "${OUT}/sysfs/os-release.txt" 2>/dev/null

# ------------------------------------------------------------------- 2. gpu

say "2/6  GPU and driver"

note "## GPU"
note ""
note '```'
if have lspci; then
  lspci -nn 2>/dev/null | grep -Ei 'vga|3d controller|display' \
    | tee "${OUT}/sysfs/lspci-gpu.txt" | tee -a "${NOTES}"
else
  echo "lspci NOT INSTALLED - install pciutils and re-run" | tee -a "${NOTES}"
fi

if have glxinfo; then
  glxinfo -B 2>/dev/null | grep -Ei 'opengl renderer|opengl version|device' | tee -a "${NOTES}"
fi
if have vulkaninfo; then
  vulkaninfo --summary > "${OUT}/vulkaninfo-summary.txt" 2>/dev/null \
    && grep -Ei 'driverName|driverInfo|deviceName' "${OUT}/vulkaninfo-summary.txt" | head -6 | tee -a "${NOTES}"
else
  echo "vulkaninfo NOT INSTALLED (vulkan-tools) - driver version will be unknown" | tee -a "${NOTES}"
fi
note '```'
note ""

# --------------------------------------------------------------- 3. sensors

say "3/6  hwmon sensor nodes"
echo "Looking for the node that reports GPU power. rigbench reads power1_average."

note "## hwmon nodes"
note ""
note '```'
for h in /sys/class/hwmon/hwmon*; do
  [ -e "$h" ] || continue
  hname="$(cat "$h/name" 2>/dev/null || echo '?')"
  files="$(ls "$h" 2>/dev/null | grep -E '^(power1_average|temp1_input|freq1_input|fan1_input|in0_input)$' | tr '\n' ' ')"
  line="$(basename "$h")  name=${hname}  [${files:-none of the fields rigbench wants}]"
  echo "$line" | tee -a "${NOTES}"
  # Prove readability as a NORMAL user - if this needs root, unattended runs need elevation.
  if [ -r "$h/power1_average" ]; then
    echo "    power1_average = $(cat "$h/power1_average" 2>/dev/null) (microwatts, readable as $(id -un))" | tee -a "${NOTES}"
  elif [ -e "$h/power1_average" ]; then
    echo "    power1_average EXISTS BUT IS NOT READABLE as $(id -un) <-- important" | tee -a "${NOTES}"
  fi
done
note '```'
note ""

# Battery, for handhelds.
if [ -d /sys/class/power_supply ]; then
  ls /sys/class/power_supply > "${OUT}/sysfs/power-supply.txt" 2>/dev/null
fi

# ----------------------------------------------------- 4. steam / session

say "4/6  Steam packaging and session type"

STEAM_PKG="unknown"
if have flatpak && flatpak list --app 2>/dev/null | grep -qi 'valvesoftware.steam'; then
  STEAM_PKG="flatpak"
elif have snap && snap list 2>/dev/null | grep -qi '^steam'; then
  STEAM_PKG="snap"
elif have steam; then
  STEAM_PKG="native"
fi

GAMESCOPE="no"
pgrep -x gamescope >/dev/null 2>&1 && GAMESCOPE="yes"

note "## Steam and session"
note ""
note '```'
{
  echo "steam packaging: ${STEAM_PKG}"
  echo "session type:    ${XDG_SESSION_TYPE:-unset}"
  echo "gamescope running: ${GAMESCOPE}"
  echo "desktop:         ${XDG_CURRENT_DESKTOP:-unset}"
  have mangohud && echo "mangohud:        $(mangohud --version 2>&1 | head -1)" || echo "mangohud:        NOT INSTALLED"
} 2>&1 | tee -a "${NOTES}"
note '```'
note ""

if [ "${STEAM_PKG}" = "flatpak" ]; then
  note "**Flatpak Steam detected.** Capturing from a Steam game needs a filesystem grant"
  note "and a per-title launch option - see the instructions this script printed."
  note ""
fi

# --------------------------------------------------------- 5. mangohud log

say "5/6  MangoHud capture (${CAPTURE_SECONDS}s)"

if ! have mangohud; then
  echo "!! MangoHud is not installed. This is the one thing the script cannot work around."
  echo "   Install it (most distros package 'mangohud'; SteamOS ships it) and re-run."
  note "## MangoHud"
  note ""
  note "**NOT INSTALLED - no frametime fixture captured.**"
  note ""
else
  if ! have "${WORKLOAD%% *}"; then
    echo "!! Workload '${WORKLOAD%% *}' not found."
    echo "   Install vulkan-tools for vkcube, or pass your own command:"
    echo "     $0 'your-game-command'"
    note "## MangoHud"
    note ""
    note "**Workload \`${WORKLOAD}\` not found - no frametime fixture captured.**"
    note ""
  else
    # log_interval=0 logs EVERY FRAME. The default is 100ms, which would give
    # ~10Hz aggregated samples instead of per-frame frametimes - every percentile
    # and 1% low derived from that would be meaningless. Do not remove this.
    export MANGOHUD_CONFIG="output_folder=${OUT}/mangohud,log_duration=${CAPTURE_SECONDS},autostart_log=1,log_interval=0"
    export MANGOHUD=1

    echo "Running: mangohud ${WORKLOAD}"
    echo "Logging every frame for ${CAPTURE_SECONDS}s, then killing the workload."
    echo "A window will open. Leave it alone."

    mangohud ${WORKLOAD} >"${OUT}/workload-stdout.txt" 2>&1 &
    WL_PID=$!
    sleep $((CAPTURE_SECONDS + 8))
    kill "${WL_PID}" 2>/dev/null
    wait "${WL_PID}" 2>/dev/null

    # MangoHud writes TWO files per run: the per-frame log, and a one-row
    # <name>_summary.csv of pre-aggregated stats. The summary is useless to us -
    # rigbench computes its own percentiles from raw frametimes - and picking it
    # up by accident looks like a successful capture. Exclude it explicitly.
    CSV="$(find "${OUT}/mangohud" -name '*.csv' -type f ! -name '*_summary.csv' 2>/dev/null | head -1)"
    SUMMARY="$(find "${OUT}/mangohud" -name '*_summary.csv' -type f 2>/dev/null | head -1)"
    note "## MangoHud"
    note ""
    if [ -n "${SUMMARY}" ]; then
      note "- MangoHud also wrote \`$(basename "${SUMMARY}")\` (its own aggregates)."
      note "  Kept as a cross-check only; rigbench derives everything from raw frametimes."
      note ""
    fi
    if [ -n "${CSV}" ]; then
      ROWS="$(wc -l < "${CSV}")"
      echo "Captured: ${CSV} (${ROWS} lines)"
      note "- config: \`${MANGOHUD_CONFIG}\`"
      note "- file: \`$(basename "${CSV}")\`, ${ROWS} lines"
      note ""
      note "First 6 lines VERBATIM (this is what the parser gets written against):"
      note ""
      note '```'
      head -6 "${CSV}" | tee -a "${NOTES}"
      note '```'
      note ""
      if [ "${ROWS}" -lt 500 ]; then
        echo "!! Only ${ROWS} lines for ${CAPTURE_SECONDS}s. Expected thousands."
        echo "   log_interval=0 may not have taken effect - flag this."
        note "**WARNING: only ${ROWS} lines - suspiciously few for per-frame logging.**"
        note ""
      fi
    elif [ -n "${SUMMARY}" ]; then
      echo "!! Only a _summary.csv was written - no per-frame log."
      echo "   MangoHud logged, but not per frame. Flag this: log_interval=0 was ignored."
      note "**ONLY A SUMMARY WAS WRITTEN - no per-frame log.** log_interval=0 did not take"
      note "effect on this MangoHud build. The parser cannot be written from a summary."
      note ""
    else
      echo "!! No CSV was written to ${OUT}/mangohud"
      echo "   Check ${OUT}/workload-stdout.txt for why."
      note "**NO CSV WRITTEN.** MangoHud ran but produced no log - see workload-stdout.txt."
      note ""
    fi
    unset MANGOHUD MANGOHUD_CONFIG
  fi
fi

# ------------------------------------------------------- 6. gamescope delta

say "6/6  gamescope comparison (optional)"

if have gamescope && have mangohud && have "${WORKLOAD%% *}"; then
  echo "Capturing the same workload under gamescope for comparison."
  mkdir -p "${OUT}/mangohud-gamescope"
  export MANGOHUD_CONFIG="output_folder=${OUT}/mangohud-gamescope,log_duration=${CAPTURE_SECONDS},autostart_log=1,log_interval=0"
  export MANGOHUD=1
  gamescope -w 1280 -h 720 -- ${WORKLOAD} >"${OUT}/workload-gamescope-stdout.txt" 2>&1 &
  GS_PID=$!
  sleep $((CAPTURE_SECONDS + 8))
  kill "${GS_PID}" 2>/dev/null
  wait "${GS_PID}" 2>/dev/null
  unset MANGOHUD MANGOHUD_CONFIG
  GCSV="$(find "${OUT}/mangohud-gamescope" -name '*.csv' -type f ! -name '*_summary.csv' 2>/dev/null | head -1)"
  note "## gamescope comparison"
  note ""
  if [ -n "${GCSV}" ]; then
    note "- captured, $(wc -l < "${GCSV}") lines"
  else
    note "- gamescope ran but wrote no log"
  fi
  note ""
else
  echo "Skipped (gamescope not installed, or no workload). Not a problem."
  note "## gamescope comparison"
  note ""
  note "Skipped - gamescope not available on this machine."
  note ""
fi

# ------------------------------------------------------------------ package

TARBALL="${OUT_ROOT}/${STAMP}.tar.gz"
tar -czf "${TARBALL}" -C "${OUT_ROOT}" "${STAMP}" 2>/dev/null

say "Done"
cat <<EOF

Output:   ${OUT}
Tarball:  ${TARBALL}
Notes:    ${NOTES}

Bring the tarball back to the Mac. Everything rigbench needs is in it.

EOF

if [ "${STEAM_PKG}" = "flatpak" ]; then
cat <<'EOF'
--------------------------------------------------------------------
Flatpak Steam is installed, and this is the case rigbench cannot
assume its way through: the sandbox may block both the capture layer
and the output folder. Worth doing once, by hand:

  flatpak override --user --filesystem=$HOME/rigbench-fixtures com.valvesoftware.Steam

Then set a game's Steam launch options to:

  MANGOHUD=1 MANGOHUD_CONFIG=output_folder=/home/YOUR_USER/rigbench-fixtures,log_duration=60,autostart_log=1,log_interval=0 %command%

Launch it, play a minute, quit, and check whether a .csv appeared.
Whether the override was REQUIRED is the answer we need - if capture
cannot be made to work under Flatpak at all, say so. That changes the
design and is a real result, not a failure.
--------------------------------------------------------------------
EOF
fi
