#!/usr/bin/env bash
# harvest-capture.sh - collect and sanity-check MangoHud logs from a real workload.
#
# collect-fixtures-linux.sh runs its own throwaway workload. This one harvests logs
# from whatever YOU ran - a Steam game, a benchmark, anything - and reports whether
# the capture is usable before you carry it anywhere.
#
#   ./harvest-capture.sh                     # harvests ~/rigbench-fixtures
#   ./harvest-capture.sh /path/to/logs       # harvests somewhere else
#
# Prints, per log: frame count, duration, mean fps, and the CORRUPT-ROW RATE.
# That last one is the number worth having: MangoHud intermittently writes its
# absolute clock into the frametime column, and the rate under real GPU load is
# currently unknown (a trivial vkcube run showed 7 in 8631).

set -u

SRC="${1:-${HOME}/rigbench-fixtures}"
OUT_ROOT="${HOME}/rigbench-harvest"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="${OUT_ROOT}/${STAMP}"

mkdir -p "${OUT}/logs"

echo
echo "Harvesting from: ${SRC}"

# Exclude MangoHud's own _summary.csv - one row of its aggregates, never parsed.
mapfile -t LOGS < <(find "${SRC}" -name '*.csv' -type f ! -name '*_summary.csv' 2>/dev/null | sort)

if [ "${#LOGS[@]}" -eq 0 ]; then
  echo "No per-frame logs found under ${SRC}."
  echo
  echo "If you were capturing a Steam game, the log lands wherever output_folder"
  echo "pointed in the launch options - check that path, not this one."
  exit 1
fi

printf '\n%-42s %8s %9s %8s %8s %s\n' FILE FRAMES SECONDS FPS CORRUPT ""
printf '%s\n' "----------------------------------------------------------------------------------------"

for f in "${LOGS[@]}"; do
  # Row layout established in the findings log: 2-line preamble, header on line 3,
  # frametime = field 2 in MILLISECONDS, elapsed = last field in NANOSECONDS.
  read -r FRAMES SECS FPS CORRUPT <<EOF
$(awk -F, '
    NR<=3 { next }
    {
      n++
      ft=$2+0; el=$NF+0
      if (n==1) first=el
      last=el
      # A frame whose reported frametime cannot fit inside the whole capture is
      # the absolute-clock leak. Deliberately NOT a magnitude threshold - a real
      # stutter is large too, but it agrees with its own elapsed delta.
      if (prev!="" ) { d=(el-prev)/1000000; if (ft-d > 1000 || d-ft > 1000) bad++ }
      prev=el
    }
    END {
      dur=(last-first)/1000000000
      printf "%d %.2f %.2f %d", n, dur, (dur>0? n/dur : 0), bad+0
    }
  ' "$f")
EOF

  RATE="0"
  [ "${FRAMES}" -gt 0 ] && RATE="$(awk -v c="${CORRUPT}" -v n="${FRAMES}" 'BEGIN{printf "%.3f", c*100/n}')"

  FLAG=""
  awk -v r="${RATE}" 'BEGIN{exit !(r>0.5)}' && FLAG="  <-- ABOVE 0.5% GATE"
  [ "${FRAMES}" -lt 500 ] && FLAG="${FLAG}  <-- TOO FEW FRAMES (log_interval=0 not set?)"

  printf '%-42s %8s %9s %8s %6s%% %s\n' "$(basename "$f" | cut -c1-42)" "${FRAMES}" "${SECS}" "${FPS}" "${RATE}" "${FLAG}"

  cp "$f" "${OUT}/logs/"
done

# Keep the summaries alongside, clearly marked, for cross-checking only.
find "${SRC}" -name '*_summary.csv' -type f -exec cp {} "${OUT}/logs/" \; 2>/dev/null

TARBALL="${OUT_ROOT}/${STAMP}.tar.gz"
tar -czf "${TARBALL}" -C "${OUT_ROOT}" "${STAMP}" 2>/dev/null

cat <<EOF

Copied to: ${OUT}/logs
Tarball:   ${TARBALL}

What the columns mean:
  FPS      - mean over the whole capture. A real game should VARY; if this looks
             metronomic the workload was not loading the GPU.
  CORRUPT  - rows where frametime contradicts its own elapsed delta. rigbench
             excludes these from distribution metrics but counts them. Above
             0.5% the run should not be scored.

EOF
