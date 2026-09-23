#!/usr/bin/env bash
# Pinned headless export. Usage: tools/export.sh linux|macos
# The build ID is the git short sha of the exported commit, so the tree must be
# clean: a build ID that doesn't identify its content is worthless as evidence.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "${ROOT}/tests/lib/godot.sh"

case "${1:-}" in
	linux) PRESET="Linux"; OUT="${ROOT}/build/linux/superbench.x86_64" ;;
	macos) PRESET="macOS"; OUT="${ROOT}/build/macos/superbench.zip" ;;
	*) echo "usage: tools/export.sh linux|macos" >&2; exit 2 ;;
esac

GODOT_BIN="$(find_godot)"
require_pin "${GODOT_BIN}"
if [[ -n "$(git -C "${ROOT}" status --porcelain -- .)" ]]; then
	echo "ERROR: superbench/ has uncommitted changes; commit first so the build ID identifies the content." >&2
	exit 1
fi
SHA="$(git -C "${ROOT}" rev-parse --short=7 HEAD)"
echo "${SHA}" >"${ROOT}/build_id.txt"
trap 'rm -f "${ROOT}/build_id.txt"' EXIT

mkdir -p "$(dirname "${OUT}")"
[[ -d "${ROOT}/.godot" ]] || "${GODOT_BIN}" --headless --path "${ROOT}" --import >/dev/null 2>&1
run_with_timeout 600 "${GODOT_BIN}" --headless --path "${ROOT}" --export-release "${PRESET}" "${OUT}"
cp "${ROOT}/superbench.cfg.template" "$(dirname "${OUT}")/"
echo "exported build ${SHA} -> ${OUT}"
