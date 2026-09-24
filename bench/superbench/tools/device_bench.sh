#!/usr/bin/env bash
# One real superbench lap on a SteamOS device, driven over SSH.
# Usage: tools/device_bench.sh <ssh-alias> <WxH> <preset> <local-out-dir> [--mangohud]
# What it does:
# - Adopts the live desktop/Game-Mode session's environment (DISPLAY,
#   XAUTHORITY, WAYLAND_DISPLAY, XDG_RUNTIME_DIR) via
#   ~/superbench-run/session-env.sh, so it can talk to that session's X/Wayland
#   server over a plain SSH login. Operator decision 2026-09-23: no
#   systemd-inhibit / polkit involvement -- the device's auto-suspend is
#   disabled at the OS level instead. If no compositor process is found,
#   prints "no graphical session found" and exits 1 without running the
#   harness.
# - If ~/superbench-run/set-mode.sh exists on the device, calls it first with WxH.
#   The harness never changes the display mode, so the mode must already match.
# - With --mangohud, MangoHud logs every frame with its HUD hidden (spec §8.4.1).
# Prints rc=<harness exit code>, copies the run dir to <local-out-dir>, and exits
# with that code.
#
# Wrapper exit codes. These fire only when the harness either never ran or
# was aborted before completing a lap -- no result file, no "rc=" line from
# a finished harness run -- so context always disambiguates them from a
# harness exit. The harness's own CONTRACT.md exit codes run 0-7, not 0-5,
# and codes 1-3 below do collide numerically with harness codes 1-3; that's
# pre-existing and left as is (renumbering would just move the same
# disambiguate-by-context requirement onto different numbers). Code 10 is
# chosen outside 0-7 so it can never be mistaken for a harness code:
#   1  no graphical session found (session-env.sh) -- numerically collides
#      with harness 1, "Unexpected internal error"
#   2  usage error (bad WxH/preset/--mangohud argument) -- numerically
#      collides with harness 2, "Config invalid (missing/unknown key,
#      malformed value)"
#   3  set-mode.sh failed to apply the requested resolution -- numerically
#      collides with harness 3, "Resolution not applied (applied ≠
#      requested)"
#   10 --mangohud: the HUD-hiding xdotool keypress failed to send; the
#      harness is killed rather than left to produce a result with the HUD
#      still visible, which would silently violate spec §8.4.1
#   11 the harness itself succeeded (rc=0) but the local output directory
#      couldn't be created, or the scp copy-back of the run dir failed or was
#      incomplete -- a lap must not be reported as a pass with a missing or
#      partial result. If the harness itself failed, its own code (0-7) is
#      kept instead of 11 -- 11 only ever masks what would otherwise be 0.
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

"${HOME}/superbench-run/session-env.sh" >"${DIR}/session-env.out" 2>"${DIR}/session.log"
SESSION_RC=$?
if [[ ${SESSION_RC} -ne 0 ]]; then
	echo "no graphical session found"
	exit 1
fi
eval "$(cat "${DIR}/session-env.out")"
echo "session: $(tail -1 "${DIR}/session.log")"

if [[ -x "${HOME}/superbench-run/set-mode.sh" ]]; then
	if ! "${HOME}/superbench-run/set-mode.sh" "${RES}" >"${DIR}/set-mode.log" 2>&1; then
		echo "set-mode failed: $(tail -1 "${DIR}/set-mode.log")"
		exit 3
	fi
	sleep 3
fi
# Task 6 finding: on this device's MangoHud build (v0.8.3-rc1-24-g33c2c7dd+),
# "no_display" silently disables ALL logging -- confirmed empirically with
# vkmark: identical MANGOHUD_CONFIG minus "no_display" reliably logs every
# frame; with "no_display" the output folder stays empty every time,
# regardless of autostart_log/log_interval. So the HUD is hidden a different
# way: bind toggle_hud to an unused key and send that key via xdotool right
# after launch, well before the measured lap starts (bench.gd has no
# _input/_unhandled_input handling, so this cannot affect the benchmark).
MANGOHUD_TOGGLE_KEY="F13"
if [[ "${MANGOHUD_FLAG}" == "--mangohud" ]]; then
	export MANGOHUD=1 MANGOHUD_CONFIG="toggle_hud=${MANGOHUD_TOGGLE_KEY},autostart_log=1,log_interval=0,output_folder=${DIR}/mangohud"
	# Backgrounded only on this path, so the HUD-hiding key can be sent mid-launch:
	# launch, wait for the window, send the toggle, then wait for the harness to
	# finish. If the keypress can't be sent, the harness would otherwise run its
	# full lap with the HUD visible and still look like a normal pass -- a silent
	# spec §8.4.1 violation. So fail loudly instead: kill the harness and exit
	# with a distinct wrapper code (10; see the exit-code table above), matching
	# how session-env.sh and set-mode.sh already fail loudly above.
	timeout 900 \
		"${HOME}/superbench/superbench.x86_64" -- --benchmark "--superbench-dir=${DIR}" >"${DIR}/out.log" 2>"${DIR}/err.log" &
	HARNESS_PID=$!
	sleep 5
	if ! xdotool key --clearmodifiers "${MANGOHUD_TOGGLE_KEY}"; then
		echo "xdotool toggle_hud key send failed" >&2
		kill "${HARNESS_PID}" 2>/dev/null
		wait "${HARNESS_PID}" 2>/dev/null
		exit 10
	fi
	wait "${HARNESS_PID}"
	RC=$?
else
	timeout 900 \
		"${HOME}/superbench/superbench.x86_64" -- --benchmark "--superbench-dir=${DIR}" >"${DIR}/out.log" 2>"${DIR}/err.log"
	RC=$?
fi
echo "rc=${RC} $(grep '^superbench: ' "${DIR}/err.log" | tail -1)"
exit "${RC}"
REMOTE
RC=$?
if ! mkdir -p "${OUT}"; then
	echo "device_bench: mkdir -p ${OUT} failed" >&2
	[[ ${RC} -eq 0 ]] && RC=11
elif ! scp -q -r "${HOST}:${RUN}/." "${OUT}/"; then
	echo "device_bench: copy-back of ${HOST}:${RUN} failed" >&2
	[[ ${RC} -eq 0 ]] && RC=11
fi
exit "${RC}"
