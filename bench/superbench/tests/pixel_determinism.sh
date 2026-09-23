#!/usr/bin/env bash
# Spec §8.2 (pixels, same machine): renders every zone's frame twice per preset,
# at a fixed simulated frame rate, and requires byte-identical PNGs.
# It needs a real display. The windows are small and never fullscreen.
# Usage: tests/pixel_determinism.sh [preset...]   (default: low medium high ultra)
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "${ROOT}/tests/lib/godot.sh"
GODOT_BIN="$(find_godot)" || exit 1
require_pin "${GODOT_BIN}" || exit 1
if [[ $# -eq 0 ]]; then
	PRESETS=(low medium high ultra)
else
	PRESETS=("$@")
fi

# Per-zone pixel tolerance (spec §8.2 note). bash 3.2 has no associative
# arrays, so each tolerance is its own ZONE_TOLERANCE_<zone id> variable, read
# back via indirect expansion in zone_tolerance(). Zones with no variable here
# default to 0 (byte-identical).
# gi is SDFGI, whose GPU light accumulation is not bit-exact run to run; diffs
# measured 2026-09-23 on the M3 Ultra were <= 2/255 on 1.7-5.9% of pixels
# (operator-approved tolerance; spec §8.2 note).
ZONE_TOLERANCE_gi=2

zone_tolerance() { # zone_tolerance <zone-id> -> prints its tolerance, default 0
	local var="ZONE_TOLERANCE_$1"
	echo "${!var:-0}"
}

WORK="$(mktemp -d)"
trap 'rm -rf "${WORK}"' EXIT
FAILED=0

render() { # render <preset> <run>
	run_with_timeout 300 "${GODOT_BIN}" --path "${ROOT}" --fixed-fps 60 --windowed --resolution 1280x720 \
		--script res://tools/zone_frames.gd -- "--out=${WORK}/$1/$2" "--preset=$1" >"${WORK}/$1-$2.log" 2>&1
	local rc=$?
	if [[ "${rc}" != "0" ]] || grep -qE 'SCRIPT ERROR|ERROR:' "${WORK}/$1-$2.log"; then
		echo "FAIL: preset $1 run $2 (exit ${rc}):" >&2
		grep -E 'SCRIPT ERROR|ERROR:|zone_frames:' "${WORK}/$1-$2.log" >&2
		return 1
	fi
}

for p in "${PRESETS[@]}"; do
	render "${p}" a && render "${p}" b || { FAILED=1; continue; }
	count=$(find "${WORK}/${p}/a" -name '*.png' | wc -l | tr -d ' ')
	[[ "${count}" == "6" ]] || { echo "FAIL: preset ${p} rendered ${count} zone frames, want 6" >&2; FAILED=1; }
	for f in "${WORK}/${p}/a"/*.png; do
		z="$(basename "${f}")"
		zone_id="${z%.png}"
		tol="$(zone_tolerance "${zone_id}")"
		if cmp -s "${f}" "${WORK}/${p}/b/${z}"; then
			echo "ok    ${p} ${z}"
		elif [[ "${tol}" -gt 0 ]]; then
			diff_out="$("${GODOT_BIN}" --headless --path "${ROOT}" --script res://tools/image_diff.gd -- "${f}" "${WORK}/${p}/b/${z}" "--max-diff=${tol}" 2>&1)"
			diff_rc=$?
			diff_line="$(grep '^image_diff:' <<<"${diff_out}")"
			if [[ "${diff_rc}" == "0" ]]; then
				echo "ok~   ${p} ${z}: ${diff_line}"
			else
				echo "DIFF  ${p} ${z}: ${diff_line}"
				FAILED=1
			fi
		else
			echo "DIFF  ${p} ${z}: $("${GODOT_BIN}" --headless --path "${ROOT}" --script res://tools/image_diff.gd -- "${f}" "${WORK}/${p}/b/${z}" 2>&1 | grep '^image_diff:')"
			FAILED=1
		fi
	done
done
[[ "${FAILED}" == "0" ]] && echo "OK: every zone frame is pixel-identical across runs (within the per-zone tolerance)." && exit 0
exit 1
