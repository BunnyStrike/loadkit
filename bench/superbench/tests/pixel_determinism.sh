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
		if cmp -s "${f}" "${WORK}/${p}/b/${z}"; then
			echo "ok    ${p} ${z}"
		else
			echo "DIFF  ${p} ${z}: $("${GODOT_BIN}" --headless --path "${ROOT}" --script res://tools/image_diff.gd -- "${f}" "${WORK}/${p}/b/${z}" 2>&1 | grep '^image_diff:')"
			FAILED=1
		fi
	done
done
[[ "${FAILED}" == "0" ]] && echo "OK: every zone frame is pixel-identical across runs." && exit 0
exit 1
