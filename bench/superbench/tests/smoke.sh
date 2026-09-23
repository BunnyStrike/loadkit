#!/usr/bin/env bash
# End-to-end: runs the REAL harness and checks the contract from outside.
# Cases 1-2 run headless. Cases 3-5 need a real display (the Mac dev loop) and
# take over the screen in exclusive fullscreen for ~20 s — don't touch the
# machine while they run (losing focus is exit 4, by design).
#   SUPERBENCH_SMOKE_HEADLESS_ONLY=1  skip cases 3-5
#   SUPERBENCH_KEEP=<dir>              copy the valid result file there
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "${ROOT}/tests/lib/godot.sh"
GODOT_BIN="$(find_godot)" || exit 1
require_pin "${GODOT_BIN}" || exit 1
WORK="$(mktemp -d)"
trap 'rm -rf "${WORK}"' EXIT
FAILED=0
fail() { echo "FAIL: $*" >&2; FAILED=1; }
results() { find "${WORK}" -maxdepth 1 -name 'superbench_*.csv' | wc -l | tr -d ' '; }

# run <headless:0|1> <user args...> ; sets RC and ERR
run() {
	local headless="$1"; shift
	local extra=()
	[[ "${headless}" == "1" ]] && extra=(--headless)
	# ${extra[@]+...}: macOS ships bash 3.2, where "${empty[@]}" under set -u is an error.
	run_with_timeout 300 "${GODOT_BIN}" ${extra[@]+"${extra[@]}"} --path "${ROOT}" -- "$@" \
		>"${WORK}/out.log" 2>"${WORK}/err.log"
	RC=$?
	ERR="$(grep '^superbench: ' "${WORK}/err.log" | tail -1)"
}

echo "1. no --benchmark -> exit 0, nothing written"
run 1 "--superbench-dir=${WORK}"
[[ "${RC}" == "0" ]] || fail "exit ${RC}, want 0"
[[ "$(results)" == "0" ]] || fail "a result file was written"

echo "2. unknown config key -> exit 2, one stderr line, nothing written"
printf 'resolution=1920x1080\npreset=high\nfps=60\n' >"${WORK}/superbench.cfg"
run 1 --benchmark "--superbench-dir=${WORK}"
[[ "${RC}" == "2" ]] || fail "exit ${RC}, want 2"
[[ "${ERR}" == *"unknown key fps"* ]] || fail "stderr reason: '${ERR}'"
[[ "$(results)" == "0" ]] || fail "a result file was written"

if [[ "${SUPERBENCH_SMOKE_HEADLESS_ONLY:-0}" != "1" ]]; then
	echo "3. resolution the display is not in -> exit 3, applied size reported"
	printf 'resolution=1x1\npreset=low\n' >"${WORK}/superbench.cfg"
	run 0 --benchmark "--superbench-dir=${WORK}"
	[[ "${RC}" == "3" ]] || fail "exit ${RC}, want 3 (stderr: ${ERR})"
	APPLIED="$(sed -nE 's/.*applied ([0-9]+x[0-9]+).*/\1/p' <<<"${ERR}")"
	[[ -n "${APPLIED}" ]] || fail "could not read the applied resolution from '${ERR}'"
	[[ "$(results)" == "0" ]] || fail "a result file was written"

	echo "4. the display's own resolution -> exit 0, exactly one conforming file"
	printf 'resolution=%s\npreset=low\n' "${APPLIED}" >"${WORK}/superbench.cfg"
	run 0 --benchmark "--superbench-dir=${WORK}"
	[[ "${RC}" == "0" ]] || fail "exit ${RC}, want 0 (stderr: ${ERR})"
	[[ "$(results)" == "1" ]] || fail "$(results) result files, want 1"
	FILE="$(find "${WORK}" -maxdepth 1 -name 'superbench_*.csv' | head -1)"
	python3 "${ROOT}/tools/check_result.py" "${FILE}" || fail "result file violates the contract"
	[[ -n "${SUPERBENCH_KEEP:-}" && -n "${FILE}" ]] && cp "${FILE}" "${SUPERBENCH_KEEP}/" && echo "kept ${FILE} -> ${SUPERBENCH_KEEP}"

	echo "5. the checker catches an edited row"
	python3 - "${FILE}" "${WORK}/superbench_20000101T000000Z.csv" <<'PY'
import sys
lines = open(sys.argv[1]).read().split("\n")
cols = lines[4].split(",")
cols[2] = f"{float(cols[2]) + 1000:.4f}"
lines[4] = ",".join(cols)
open(sys.argv[2], "w").write("\n".join(lines))
PY
	python3 "${ROOT}/tools/check_result.py" "${WORK}/superbench_20000101T000000Z.csv" 2>/dev/null \
		&& fail "an edited frametime passed the checker"
fi

[[ "${FAILED}" == "0" ]] && echo "OK: smoke passed." && exit 0
exit 1
