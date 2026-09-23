# Shared helpers for superbench's bash tooling. Source, don't execute.
# Approach reused from novagodot/tests/run.sh (not its code).

SUPERBENCH_GODOT_PIN="4.7.2.stable.official.ed1daf0bf"

find_godot() {
	if [[ -n "${GODOT:-}" && -x "${GODOT}" ]]; then
		echo "${GODOT}"
		return 0
	fi
	if command -v godot >/dev/null 2>&1; then
		command -v godot
		return 0
	fi
	local mac_path="/Applications/Godot.app/Contents/MacOS/Godot"
	if [[ -x "${mac_path}" ]]; then
		echo "${mac_path}"
		return 0
	fi
	echo "ERROR: Godot binary not found (checked \$GODOT, PATH, ${mac_path})." >&2
	return 1
}

# require_pin <godot-bin>: refuse any engine but the pinned one — results and
# exports must be reproducible, and engine versions change rendering.
require_pin() {
	local got
	got="$("$1" --version 2>/dev/null | tr -d '[:space:]')"
	if [[ "${got}" != "${SUPERBENCH_GODOT_PIN}" ]]; then
		echo "ERROR: Godot ${got:-unknown} is not the pinned ${SUPERBENCH_GODOT_PIN}." >&2
		return 1
	fi
}

# timeout(1) ships with GNU coreutils and is absent on stock macOS. Godot can
# hang on a script error instead of exiting, so every run is bounded.
run_with_timeout() {
	local secs="$1"
	shift
	if command -v timeout >/dev/null 2>&1; then
		timeout "${secs}" "$@"
	elif command -v gtimeout >/dev/null 2>&1; then
		gtimeout "${secs}" "$@"
	else
		"$@" &
		local pid=$!
		( sleep "${secs}"; kill -9 "${pid}" 2>/dev/null ) &
		local watcher=$!
		wait "${pid}"
		local rc=$?
		kill -9 "${watcher}" 2>/dev/null
		wait "${watcher}" 2>/dev/null
		return "${rc}"
	fi
}

# display_resolution <godot-bin> <project-root> <scratch-dir>: prints the display's
# current WxH. The harness never changes the display mode. Asked for an impossible
# 1x1, it exits 3 and reports the mode it found ("... applied WxH").
display_resolution() {
	local bin="$1" root="$2" dir="$3"
	printf 'resolution=1x1\npreset=low\n' >"${dir}/superbench.cfg"
	run_with_timeout 120 "${bin}" --path "${root}" -- --benchmark "--superbench-dir=${dir}" >/dev/null 2>"${dir}/resolution.err"
	local rc=$?
	rm -f "${dir}/superbench.cfg"
	if [[ "${rc}" != "3" ]]; then
		echo "display_resolution: expected exit 3, got ${rc}: $(grep '^superbench: ' "${dir}/resolution.err" | tail -1)" >&2
		return 1
	fi
	sed -nE 's/^superbench: .*applied ([0-9]+x[0-9]+).*/\1/p' "${dir}/resolution.err" | tail -1
}
