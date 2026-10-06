#!/usr/bin/env bash
# End-to-end: runs the REAL harness and checks the contract from outside.
# Cases 1-2b run headless. Cases 3-5 need a real display (the Mac dev loop) and
# take over the screen in exclusive fullscreen for about 2 minutes (case 4 runs
# the full harness at low: warm-up lap plus the 76.5 s measured lap) — don't
# touch the machine while they run (losing focus is exit 4, by design).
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
partials() { find "${WORK}" -maxdepth 1 -name '*.partial' | wc -l | tr -d ' '; }
check_no_partial() { [[ "$(partials)" == "0" ]] || fail "a .partial file was left in the work dir"; }

# run <headless:0|1> <user args...> ; sets RC and ERR
run() {
	local headless="$1"; shift
	local extra=()
	[[ "${headless}" == "1" ]] && extra=(--headless)
	# ${extra[@]+...}: macOS ships bash 3.2, where "${empty[@]}" under set -u is an error.
	run_with_timeout 600 "${GODOT_BIN}" ${extra[@]+"${extra[@]}"} --path "${ROOT}" -- "$@" \
		>"${WORK}/out.log" 2>"${WORK}/err.log"
	RC=$?
	ERR="$(grep '^superbench: ' "${WORK}/err.log" | tail -1)"
}

# run_no_separator <args...> ; like run (headless) but WITHOUT the "--" separator.
run_no_separator() {
	run_with_timeout 600 "${GODOT_BIN}" --headless --path "${ROOT}" "$@" \
		>"${WORK}/out.log" 2>"${WORK}/err.log"
	RC=$?
	ERR="$(grep '^superbench: ' "${WORK}/err.log" | tail -1)"
}

echo "1. no --benchmark -> exit 0, nothing written"
run 1 "--superbench-dir=${WORK}"
[[ "${RC}" == "0" ]] || fail "exit ${RC}, want 0"
[[ "$(results)" == "0" ]] || fail "a result file was written"
check_no_partial

echo "2. unknown config key -> exit 2, one stderr line, nothing written"
printf 'resolution=1920x1080\npreset=high\nfps=60\n' >"${WORK}/superbench.cfg"
run 1 --benchmark "--superbench-dir=${WORK}"
[[ "${RC}" == "2" ]] || fail "exit ${RC}, want 2"
[[ "${ERR}" == *"unknown key fps"* ]] || fail "stderr reason: '${ERR}'"
SUPERBENCH_LINE_COUNT="$(grep -c '^superbench: ' "${WORK}/err.log")"
[[ "${SUPERBENCH_LINE_COUNT}" == "1" ]] || fail "expected exactly one 'superbench: ' stderr line, got ${SUPERBENCH_LINE_COUNT}"
[[ "$(results)" == "0" ]] || fail "a result file was written"
check_no_partial

echo "2b. ENGINE BEHAVIOUR: bare --benchmark (no '--') is swallowed by Godot -> exit 0, nothing written"
# Documents why CONTRACT.md requires '-- --benchmark': Godot 4 consumes a bare
# --benchmark as its own engine flag, so the harness never sees it, even with
# a config that would otherwise exit 2. If an engine change ever alters this,
# this case fails and the contract + recipe must be revisited.
printf 'resolution=1920x1080\npreset=high\nfps=60\n' >"${WORK}/superbench.cfg"
run_no_separator --benchmark "--superbench-dir=${WORK}"
[[ "${RC}" == "0" ]] || fail "exit ${RC}, want 0 (Godot no longer swallows a bare --benchmark? stderr: ${ERR})"
[[ -z "${ERR}" ]] || fail "the harness saw a bare --benchmark: '${ERR}'"
[[ "$(results)" == "0" ]] || fail "a result file was written"
check_no_partial

if [[ "${SUPERBENCH_SMOKE_HEADLESS_ONLY:-0}" != "1" ]]; then
	echo "3. resolution the display is not in -> exit 3, applied size reported"
	printf 'resolution=1x1\npreset=low\n' >"${WORK}/superbench.cfg"
	run 0 --benchmark "--superbench-dir=${WORK}"
	[[ "${RC}" == "3" ]] || fail "exit ${RC}, want 3 (stderr: ${ERR})"
	APPLIED="$(sed -nE 's/.*applied ([0-9]+x[0-9]+).*/\1/p' <<<"${ERR}")"
	[[ -n "${APPLIED}" ]] || fail "could not read the applied resolution from '${ERR}'"
	[[ "$(results)" == "0" ]] || fail "a result file was written"
	check_no_partial

	echo "4. the display's own resolution -> exit 0, exactly one conforming file"
	printf 'resolution=%s\npreset=low\n' "${APPLIED}" >"${WORK}/superbench.cfg"
	run 0 --benchmark "--superbench-dir=${WORK}"
	[[ "${RC}" == "0" ]] || fail "exit ${RC}, want 0 (stderr: ${ERR})"
	[[ "$(results)" == "1" ]] || fail "$(results) result files, want 1"
	check_no_partial
	FILE="$(find "${WORK}" -maxdepth 1 -name 'superbench_*.csv' | head -1)"
	python3 "${ROOT}/tools/check_result.py" "${FILE}" || fail "result file violates the contract"
	[[ -n "${SUPERBENCH_KEEP:-}" && -n "${FILE}" ]] && cp "${FILE}" "${SUPERBENCH_KEEP}/" && echo "kept ${FILE} -> ${SUPERBENCH_KEEP}"

	echo "5. the checker catches known-bad mutations of a valid result file"
	# Each mutation must independently be rejected. Output files keep the
	# superbench_<ts>.csv naming pattern so the checker's own filename gate
	# doesn't mask whether the *targeted* validation caught the mutation.
	MUTATIONS=(nan_frametime extra_column bad_zone_id frame_count_off vsync_enabled avg_fps_off)
	m_i=0
	for MUTATION in "${MUTATIONS[@]}"; do
		m_i=$((m_i + 1))
		MUT_FILE="$(printf '%s/superbench_20000101T%06dZ.csv' "${WORK}" "${m_i}")"
		python3 - "${FILE}" "${MUT_FILE}" "${MUTATION}" <<'PY'
import json
import sys

src, dst, mutation = sys.argv[1], sys.argv[2], sys.argv[3]
prefix = "# superbench-meta: "
lines = open(src).read().split("\n")
while lines and lines[-1] == "":
	lines.pop()
meta = json.loads(lines[0][len(prefix):])
header = lines[1]
body = lines[2:]

if mutation == "nan_frametime":
	cols = body[0].split(",")
	cols[2] = "nan"
	body[0] = ",".join(cols)
elif mutation == "extra_column":
	cols = body[0].split(",")
	cols.append("9.9999")
	body[0] = ",".join(cols)
elif mutation == "bad_zone_id":
	meta["zones"][0]["id"] = "Bad-Zone!"
elif mutation == "frame_count_off":
	meta["frame_count"] = meta["frame_count"] + 1
elif mutation == "vsync_enabled":
	meta["vsync"] = "enabled"
elif mutation == "avg_fps_off":
	meta["zone_summary"][0]["avg_fps"] = meta["zone_summary"][0]["avg_fps"] * 1.05
else:
	raise SystemExit(f"unknown mutation {mutation!r}")

out = [prefix + json.dumps(meta), header] + body
open(dst, "w").write("\n".join(out) + "\n")
PY
		python3 "${ROOT}/tools/check_result.py" "${MUT_FILE}" >/dev/null 2>&1 \
			&& fail "mutation '${MUTATION}' passed the checker"
	done
fi

[[ "${FAILED}" == "0" ]] && echo "OK: smoke passed." && exit 0
exit 1
