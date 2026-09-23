#!/usr/bin/env bash
# Spec §8.2 (pixels, same machine): renders every zone's frame twice per preset,
# at a fixed simulated frame rate, and requires byte-identical PNGs (cold/cold).
# It also renders a third run after one warm-up-style lap (--after-lap) and
# compares it against the first cold run with the same rules. Those lines are
# tagged `lap`: they check the harness path, where each zone is measured on its
# second activation.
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

# Per-zone pixel tolerance (spec §8.2 note), two limits per zone:
# - ZONE_TOLERANCE_<zone id>: the max channel difference (0-255);
# - ZONE_MAX_FRACTION_<zone id>: the max fraction of pixels that may differ.
# bash 3.2 has no associative arrays, so each limit is its own variable, read
# back via indirect expansion in zone_tolerance() / zone_max_fraction(). A zone
# with no ZONE_TOLERANCE_ variable must be byte-identical.
# gi is SDFGI, whose GPU light accumulation is not bit-exact run to run; diffs
# measured 2026-09-23 on the M3 Ultra were <= 2/255 on 1.7-5.9% of pixels
# (operator-approved tolerance; spec §8.2 note). The 0.15 fraction bounds how
# much of the frame may carry that noise.
ZONE_TOLERANCE_gi=2
ZONE_MAX_FRACTION_gi=0.15

zone_tolerance() { # zone_tolerance <zone-id> -> prints its max channel diff, default 0
	local var="ZONE_TOLERANCE_$1"
	echo "${!var:-0}"
}

zone_max_fraction() { # zone_max_fraction <zone-id> -> prints its max differing fraction, default 1.0 (no limit)
	local var="ZONE_MAX_FRACTION_$1"
	echo "${!var:-1.0}"
}

WORK="$(mktemp -d)"
trap 'rm -rf "${WORK}"' EXIT
FAILED=0

render() { # render <preset> <run> [extra zone_frames args...]
	local p="$1" r="$2"
	shift 2
	run_with_timeout 300 "${GODOT_BIN}" --path "${ROOT}" --fixed-fps 60 --windowed --resolution 1280x720 \
		--script res://tools/zone_frames.gd -- "--out=${WORK}/${p}/${r}" "--preset=${p}" "$@" >"${WORK}/${p}-${r}.log" 2>&1
	local rc=$?
	if [[ "${rc}" != "0" ]] || grep -qE 'SCRIPT ERROR|ERROR:' "${WORK}/${p}-${r}.log"; then
		echo "FAIL: preset ${p} run ${r} (exit ${rc}):" >&2
		grep -E 'SCRIPT ERROR|ERROR:|zone_frames:' "${WORK}/${p}-${r}.log" >&2
		return 1
	fi
}

compare() { # compare <tag> <preset> <run> <other run> : every zone frame of <run> against <other run>
	local tag="$1" p="$2" ra="$3" rb="$4" f z zone_id tol frac diff_out diff_rc diff_line
	for f in "${WORK}/${p}/${ra}"/*.png; do
		z="$(basename "${f}")"
		zone_id="${z%.png}"
		tol="$(zone_tolerance "${zone_id}")"
		frac="$(zone_max_fraction "${zone_id}")"
		if cmp -s "${f}" "${WORK}/${p}/${rb}/${z}"; then
			echo "ok    ${tag}${p} ${z}"
		elif [[ "${tol}" -gt 0 ]]; then
			diff_out="$("${GODOT_BIN}" --headless --path "${ROOT}" --script res://tools/image_diff.gd -- "${f}" "${WORK}/${p}/${rb}/${z}" "--max-diff=${tol}" "--max-fraction=${frac}" 2>&1)"
			diff_rc=$?
			diff_line="$(grep '^image_diff:' <<<"${diff_out}")"
			if [[ "${diff_rc}" == "0" ]]; then
				echo "ok~   ${tag}${p} ${z}: ${diff_line}"
			else
				echo "DIFF  ${tag}${p} ${z}: ${diff_line}"
				FAILED=1
			fi
		else
			echo "DIFF  ${tag}${p} ${z}: $("${GODOT_BIN}" --headless --path "${ROOT}" --script res://tools/image_diff.gd -- "${f}" "${WORK}/${p}/${rb}/${z}" 2>&1 | grep '^image_diff:')"
			FAILED=1
		fi
	done
}

for p in "${PRESETS[@]}"; do
	render "${p}" a && render "${p}" b && render "${p}" lap --after-lap || { FAILED=1; continue; }
	for r in a lap; do
		count=$(find "${WORK}/${p}/${r}" -name '*.png' | wc -l | tr -d ' ')
		[[ "${count}" == "6" ]] || { echo "FAIL: preset ${p} run ${r} rendered ${count} zone frames, want 6" >&2; FAILED=1; }
	done
	compare "" "${p}" a b
	compare "lap " "${p}" lap a
done
[[ "${FAILED}" == "0" ]] && echo "OK: every zone frame is pixel-identical across runs, cold and after a lap (within the per-zone tolerance)." && exit 0
exit 1
