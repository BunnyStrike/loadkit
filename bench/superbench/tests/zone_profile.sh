#!/usr/bin/env bash
# S3 relative zone-profile sanity on the Mac (spec §9 S3).
# Runs the real harness in exclusive fullscreen once per preset, then prints each
# zone's average fps and GPU share. Each preset takes over the display for a few
# minutes; don't touch the machine (losing focus is exit 4).
# Usage: tests/zone_profile.sh [preset...]   (default: low ultra, lowest first)
#   SUPERBENCH_KEEP=<dir>  copy each preset's result file there
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "${ROOT}/tests/lib/godot.sh"
GODOT_BIN="$(find_godot)" || exit 1
require_pin "${GODOT_BIN}" || exit 1
if [[ $# -eq 0 ]]; then
	PRESETS=(low ultra)
else
	PRESETS=("$@")
fi
WORK="$(mktemp -d)"
trap 'rm -rf "${WORK}"' EXIT
RES="$(display_resolution "${GODOT_BIN}" "${ROOT}" "${WORK}")" || exit 1
echo "display: ${RES}"
FILES=()
for p in "${PRESETS[@]}"; do
	mkdir -p "${WORK}/${p}"
	printf 'resolution=%s\npreset=%s\n' "${RES}" "${p}" >"${WORK}/${p}/superbench.cfg"
	echo "running preset ${p} ..."
	run_with_timeout 900 "${GODOT_BIN}" --path "${ROOT}" -- --benchmark "--superbench-dir=${WORK}/${p}" \
		>"${WORK}/${p}.out" 2>"${WORK}/${p}.err"
	rc=$?
	if [[ "${rc}" != "0" ]]; then
		echo "FAIL: preset ${p} exited ${rc}: $(grep '^superbench: ' "${WORK}/${p}.err" | tail -1)" >&2
		exit 1
	fi
	f="$(find "${WORK}/${p}" -maxdepth 1 -name 'superbench_*.csv' | head -1)"
	python3 "${ROOT}/tools/check_result.py" "${f}" || exit 1
	[[ -n "${SUPERBENCH_KEEP:-}" ]] && cp "${f}" "${SUPERBENCH_KEEP}/${p}_$(basename "${f}")" && echo "kept ${f} -> ${SUPERBENCH_KEEP}"
	FILES+=("${f}")
done
python3 "${ROOT}/tools/zone_profile.py" --hitches "${FILES[@]}"
