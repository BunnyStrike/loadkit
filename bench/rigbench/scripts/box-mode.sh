#!/usr/bin/env bash
# box-mode.sh <game|desktop|status> [host]
#
# Switch a SteamOS box (Steam Machine / Steam Deck) between gamescope GAME mode
# and a plasma DESKTOP session, then wait for it to come back and verify the new
# mode. Also `status` to just report the current mode.
#
# Why a host-side orchestrator: the mode switch tears down the box's graphical
# session, so a script running ON the box would be killed mid-switch. This runs
# from the controlling machine and drives everything over SSH.
#
# Why the two modes matter to rigbench: some benchmarks only run in one mode -
# e.g. Metro's WinForms benchmark GUI and Portal 2 demo recording need a DESKTOP
# session (gamescope can't create desktop windows and drops synthetic keyboard),
# while Alien: Isolation runs headless in gamescope. Session mode is a
# platform-id discriminator, so bundles from the two modes never average.
#
# Underlying SteamOS commands (from /usr/bin/steamos-session-select):
#   desktop -> steamos-session-select plasma-wayland  (switch-to-desktop-mode plasma.desktop)
#   game    -> steamos-session-select gamescope       (set-default-login-mode game; switch-to-game-mode)
#
# Usage:
#   scripts/box-mode.sh status            # report current mode
#   scripts/box-mode.sh desktop           # ensure the box is in desktop mode
#   scripts/box-mode.sh game steammachine # ensure game mode on an explicit host
set -uo pipefail

target="${1:-}"
host="${2:-steammachine}"

# remote_mode: echo game | desktop | unknown for $host, or nothing if unreachable.
remote_mode() {
  ssh -o ConnectTimeout=8 -o BatchMode=yes "$host" '
    if pgrep -x gamescope >/dev/null 2>&1 || pgrep -x gamescope-wl >/dev/null 2>&1; then
      echo game
    elif pgrep -x kwin_wayland >/dev/null 2>&1 || pgrep -x kwin_x11 >/dev/null 2>&1; then
      echo desktop
    else
      echo unknown
    fi' 2>/dev/null
}

case "$target" in
  status)
    m="$(remote_mode)"
    echo "box-mode: $host is in ${m:-unreachable} mode"
    [ "$m" = game ] || [ "$m" = desktop ]
    exit $?
    ;;
  game)    sess="gamescope";      label="game (gamescope)";;
  desktop) sess="plasma-wayland"; label="desktop (plasma-wayland)";;
  *)
    echo "usage: $0 <game|desktop|status> [host]   (host default: steammachine)" >&2
    exit 2
    ;;
esac

cur="$(remote_mode)"
echo "box-mode: current=${cur:-unreachable}  target=$target  host=$host"
if [ "$cur" = "$target" ]; then
  echo "box-mode: already in $target mode - nothing to do"
  exit 0
fi
if [ -z "$cur" ]; then
  echo "box-mode: WARNING - could not reach $host to read current mode; attempting the switch anyway" >&2
fi

echo "box-mode: switching to $label ..."
# steamos-session-select asks the system steamos-manager daemon (over dbus) to
# perform the switch, then returns; the daemon tears down the session, so this
# ssh may drop or exit non-zero AFTER the request is delivered. That is expected -
# do not treat a non-zero here as failure; the poll below is the real check.
timeout 25 ssh -o ConnectTimeout=8 -o BatchMode=yes "$host" "steamos-session-select $sess" >/dev/null 2>&1 || true

echo "box-mode: waiting for $host to return in $target mode (up to 150s) ..."
deadline=$((SECONDS + 150))
now=""
while [ $SECONDS -lt $deadline ]; do
  sleep 6
  now="$(remote_mode)"
  [ -n "$now" ] && echo "  ... $now"
  if [ "$now" = "$target" ]; then
    echo "box-mode: OK - $host is now in $target mode"
    exit 0
  fi
done

echo "box-mode: TIMEOUT - $host did not reach $target mode within 150s (last seen: ${now:-unreachable})" >&2
echo "box-mode: the box may still be transitioning; re-run 'box-mode.sh status $host' in a minute." >&2
exit 1
