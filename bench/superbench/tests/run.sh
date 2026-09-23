#!/usr/bin/env bash
# superbench unit-test gate. Godot does not reliably signal failure via exit
# code (a script error can hang it), so this checks four things: exit code,
# timeout, engine error text in the output, and the runner's success sentinel.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "${ROOT}/tests/lib/godot.sh"
LOG="${ROOT}/tests/.last_run.log"
IMPORT_LOG="${ROOT}/tests/.last_import.log"
TIMEOUT_SECS=180

GODOT_BIN="$(find_godot)" || exit 1
require_pin "${GODOT_BIN}" || exit 1
echo "Using Godot: ${GODOT_BIN}"

# First run in a checkout: let Godot import the project (writes .godot/ and the
# *.uid files). The import output goes to its own log so a benign import warning
# cannot trip the error scan below.
if [[ ! -d "${ROOT}/.godot" ]]; then
	echo "First run in this checkout — importing the project."
	run_with_timeout "${TIMEOUT_SECS}" "${GODOT_BIN}" --headless --path "${ROOT}" --import >"${IMPORT_LOG}" 2>&1
fi

run_with_timeout "${TIMEOUT_SECS}" \
	"${GODOT_BIN}" --headless --path "${ROOT}" --script res://tests/run_tests.gd \
	2>&1 | tee "${LOG}"
GODOT_RC="${PIPESTATUS[0]}"

FAILED=0
if [[ "${GODOT_RC}" == "124" || "${GODOT_RC}" == "137" ]]; then
	echo "FAILURE: timed out after ${TIMEOUT_SECS}s; the last [SMOKE] line in ${LOG} names the file that hung." >&2
	FAILED=1
elif [[ "${GODOT_RC}" != "0" ]]; then
	echo "FAILURE: Godot exited with code ${GODOT_RC}." >&2
	FAILED=1
fi
if grep -qE 'SCRIPT ERROR|ERROR:' "${LOG}"; then
	echo "FAILURE: engine errors in output:" >&2
	grep -nE 'SCRIPT ERROR|ERROR:' "${LOG}" >&2
	FAILED=1
fi
if ! grep -qE '^\[RESULT\] PASS [0-9]+/[0-9]+$' "${LOG}"; then
	echo "FAILURE: success sentinel '[RESULT] PASS n/n' absent — the suite did not complete." >&2
	FAILED=1
fi
[[ "${FAILED}" == "0" ]] && echo "OK: all tests passed." && exit 0
exit 1
