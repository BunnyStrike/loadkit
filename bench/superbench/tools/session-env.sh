#!/usr/bin/env bash
# session-env.sh: print `export VAR=value` lines that adopt the live desktop
# session's environment, so a plain SSH login can act as it (X11/Wayland
# auth cookie, Wayland socket, XDG runtime dir) without any systemd-inhibit
# or polkit changes. Runs on the device. No arguments.
#
# Finds the newest process owned by the current user matching, in order:
#   gamescope-wl, kwin_x11, kwin_wayland, plasmashell
# and adopts DISPLAY, XAUTHORITY, WAYLAND_DISPLAY, XDG_RUNTIME_DIR from that
# process's /proc/<pid>/environ (whichever of the four are present there).
# gamescope-wl's environ is not readable even to other same-uid processes
# (confirmed 2026-09-23); for that one case only, falls back to already
# device-probed, independently re-verified constants instead (see below).
# Also exports SUPERBENCH_COMPOSITOR=<matched name>, so callers (set-mode.sh)
# can tell a gamescope (Game Mode) session apart from a desktop one without
# duplicating this search.
#
# stdout: only `export ...` lines -- safe to consume with `eval "$(...)"`.
# stderr: a names-only summary (process, pid, adopted var names -- never
#         values) for logging.
# Exit 1, nothing on stdout, in two cases:
#   - no candidate process matches: "no graphical session found" (stderr).
#   - a candidate matched but neither DISPLAY nor WAYLAND_DISPLAY could be
#     adopted from it (environ read denied/empty, no applicable fallback):
#     "session-env: <proc> found but no DISPLAY/WAYLAND_DISPLAY could be
#     adopted" (stderr). This is the case that used to fall through silently
#     and only surface later as an opaque "Can't open display".
set -uo pipefail

PID=""
PROC=""
for name in gamescope-wl kwin_x11 kwin_wayland plasmashell; do
	found="$(pgrep -x -u "$(id -u)" -n "${name}" 2>/dev/null || true)"
	if [[ -n "${found}" ]]; then
		PID="${found}"
		PROC="${name}"
		break
	fi
done

if [[ -z "${PID}" ]]; then
	echo "no graphical session found" >&2
	exit 1
fi

# 2>/dev/null must precede the input redirection: bash applies redirections
# left to right, and a failed "<file" open reports straight to the current
# stderr fd at that point -- putting 2>/dev/null after it would be too late
# to silence "Permission denied".
ENVIRON="$(tr '\0' '\n' 2>/dev/null <"/proc/${PID}/environ" || true)"
VARS=""
HAVE_DISPLAY=""
HAVE_WAYLAND_DISPLAY=""
while IFS= read -r line; do
	case "${line}" in
		DISPLAY=*|XAUTHORITY=*|WAYLAND_DISPLAY=*|XDG_RUNTIME_DIR=*)
			var="${line%%=*}"
			val="${line#*=}"
			printf 'export %s=%q\n' "${var}" "${val}"
			VARS="${VARS:+${VARS},}${var}"
			[[ "${var}" == "DISPLAY" ]] && HAVE_DISPLAY=1
			[[ "${var}" == "WAYLAND_DISPLAY" ]] && HAVE_WAYLAND_DISPLAY=1
			;;
	esac
done <<<"${ENVIRON}"

# gamescope hardens its own process: /proc/<pid>/environ for gamescope-wl is
# "Permission denied" even to other same-uid processes (confirmed 2026-09-23
# -- kwin_x11's environ, same uid, same ptrace_scope, reads fine, so this is
# specific to gamescope, most likely explicit process hardening rather than
# ptrace_scope). We will not work around that (no ptrace_scope/privilege
# changes). Game Mode's env is otherwise a known, device-probed constant
# (global-constraints.md device facts: "The Game Mode env has DISPLAY=:0 and
# XDG_RUNTIME_DIR=/run/user/1000"), independently re-verified live on
# 2026-09-23 (`DISPLAY=:0 XDG_RUNTIME_DIR=/run/user/1000 xrandr` succeeds
# against gamescope's embedded Xwayland with no XAUTHORITY at all). Fall back
# to exactly those two already-verified values for gamescope-wl only, and
# only when environ adoption produced nothing.
if [[ "${PROC}" == "gamescope-wl" && -z "${VARS}" ]]; then
	printf 'export DISPLAY=%q\n' ':0'
	printf 'export XDG_RUNTIME_DIR=%q\n' '/run/user/1000'
	VARS="DISPLAY,XDG_RUNTIME_DIR(fallback:environ unreadable)"
	HAVE_DISPLAY=1
fi

# A compositor process was found, but neither DISPLAY nor WAYLAND_DISPLAY
# could be adopted from it (environ read denied or empty, and -- for
# anything other than gamescope-wl -- no fallback exists). Fail loudly here
# instead of letting callers proceed with no display at all and hit an
# opaque "Can't open display" deep inside xrandr/the harness.
if [[ -z "${HAVE_DISPLAY}" && -z "${HAVE_WAYLAND_DISPLAY}" ]]; then
	echo "session-env: ${PROC} found but no DISPLAY/WAYLAND_DISPLAY could be adopted" >&2
	exit 1
fi

printf 'export SUPERBENCH_COMPOSITOR=%q\n' "${PROC}"

echo "adopted process=${PROC} pid=${PID} vars=${VARS}" >&2
