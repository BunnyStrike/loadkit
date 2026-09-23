#!/usr/bin/env bash
# One real superbench lap on a SteamOS device, driven over SSH.
# Usage: tools/device_bench.sh <ssh-alias> <WxH> <preset> <local-out-dir> [--mangohud]
# What it does:
# - Runs inside the logged-in session (DISPLAY=:0), holding a sleep inhibitor.
# - If ~/superbench-run/set-mode.sh exists on the device, calls it first with WxH.
#   The harness never changes the display mode, so the mode must already match.
# - With --mangohud, MangoHud logs every frame with its HUD hidden (spec §8.4.1).
# Prints rc=<harness exit code>, copies the run dir to <local-out-dir>, and exits
# with that code.
set -uo pipefail
HOST="${1:?usage: tools/device_bench.sh <ssh-alias> <WxH> <preset> <local-out-dir> [--mangohud]}"
RES="${2:?}"
PRESET="${3:?}"
OUT="${4:?}"
MANGOHUD_FLAG="${5:-}"

# ssh joins argv into one string and the remote shell re-parses it, so it does
# not preserve argument boundaries: an unvalidated RES/PRESET containing
# spaces or shell metacharacters (e.g. `;`) can corrupt the remote positional
# args or run an extra command. Validate strictly before the ssh call so no
# argument can carry shell metacharacters through.
if [[ ! "${RES}" =~ ^[0-9]+x[0-9]+$ ]]; then
	echo "usage: tools/device_bench.sh <ssh-alias> <WxH> <preset> <local-out-dir> [--mangohud]: <WxH> must match ^[0-9]+x[0-9]+\$, got '${RES}'" >&2
	exit 2
fi
case "${PRESET}" in
	low|medium|high|ultra) ;;
	*)
		echo "usage: tools/device_bench.sh <ssh-alias> <WxH> <preset> <local-out-dir> [--mangohud]: <preset> must be one of low|medium|high|ultra, got '${PRESET}'" >&2
		exit 2
		;;
esac
if [[ -n "${MANGOHUD_FLAG}" && "${MANGOHUD_FLAG}" != "--mangohud" ]]; then
	echo "usage: tools/device_bench.sh <ssh-alias> <WxH> <preset> <local-out-dir> [--mangohud]: fifth argument must be empty or exactly --mangohud, got '${MANGOHUD_FLAG}'" >&2
	exit 2
fi

RUN="superbench-work/run-$(date -u +%Y%m%dT%H%M%SZ)-${RES}-${PRESET}"

# ssh also drops a trailing empty argv element when it re-joins argv into the
# command string it sends the remote shell, so an empty MANGOHUD_FLAG (the
# common case: --mangohud omitted) makes the remote side see only 3 args and
# fail on `${4}` under `set -u`. Send a non-empty sentinel instead; the remote
# side only ever compares it against the literal `--mangohud`.
MANGOHUD_ARG="${MANGOHUD_FLAG:-none}"

ssh "${HOST}" bash -s -- "${RES}" "${PRESET}" "${RUN}" "${MANGOHUD_ARG}" <<'REMOTE'
set -u
RES="$1"; PRESET="$2"; DIR="${HOME}/$3"; MANGOHUD_FLAG="$4"
mkdir -p "${DIR}/mangohud"
printf 'resolution=%s\npreset=%s\n' "${RES}" "${PRESET}" >"${DIR}/superbench.cfg"
export DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/1000
if [[ -x "${HOME}/superbench-run/set-mode.sh" ]]; then
	if ! "${HOME}/superbench-run/set-mode.sh" "${RES}" >"${DIR}/set-mode.log" 2>&1; then
		echo "set-mode failed: $(tail -1 "${DIR}/set-mode.log")"
		exit 3
	fi
	sleep 3
fi
if [[ "${MANGOHUD_FLAG}" == "--mangohud" ]]; then
	export MANGOHUD=1 MANGOHUD_CONFIG="no_display,autostart_log=1,log_interval=0,output_folder=${DIR}/mangohud"
fi
timeout 900 systemd-inhibit --what=idle:sleep --why=superbench \
	"${HOME}/superbench/superbench.x86_64" -- --benchmark "--superbench-dir=${DIR}" >"${DIR}/out.log" 2>"${DIR}/err.log"
RC=$?
echo "rc=${RC} $(grep '^superbench: ' "${DIR}/err.log" | tail -1)"
exit "${RC}"
REMOTE
RC=$?
mkdir -p "${OUT}"
scp -q -r "${HOST}:${RUN}/." "${OUT}/"
exit "${RC}"
