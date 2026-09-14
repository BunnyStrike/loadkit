#!/usr/bin/env bash
# box-resolution.sh <get | WIDTHxHEIGHT | 1080p | 1440p | 4k | native> [host]
#
# Reads or sets the SteamOS GAME-MODE global render resolution - the cap
# gamescope applies to every game in game mode. It lives in the Steam client's
# per-user localconfig.vdf as:
#
#     "GameResolutionGlobal"    "2560x1440"
#
# and is the same value the game-mode UI shows as "Maximum Game Resolution".
#
# Why rigbench cares: SteamOS ships this LOW (1080p on a fresh Steam Machine
# install, 1440p on the box today) so games run smoothly out of the box - but
# that means gamescope SILENTLY CLAMPS a benchmark's resolution. A run you label
# "4k" is a lie if the box renders it at 1080p; a "native 1440p" run in game mode
# only happens if this is 1440p. Resolution is a first-class benchmark variable,
# so a runner has to be able to READ it (to record what was really rendered) and
# SET it (to bench a target resolution deterministically) rather than trust
# whatever the box happened to default to.
#
# Why the desktop dance (set only): game-mode Steam rewrites localconfig.vdf when
# it exits, so an edit made while it is running is reverted on the next write.
# The reliable path - the same one box-mode.sh + the MangoHud launch-option edit
# use - is: switch to desktop, stop Steam, edit the file, then return to game
# mode where a freshly-started Steam reads the new value. This script composes
# with box-mode.sh (expected beside it) to do exactly that, and restores the
# mode the box started in.
#
# Usage:
#   scripts/box-resolution.sh get                 # print current GameResolutionGlobal
#   scripts/box-resolution.sh 4k                  # set to 3840x2160
#   scripts/box-resolution.sh 1440p steammachine  # set to 2560x1440 on an explicit host
#   scripts/box-resolution.sh 1920x1080           # set an exact WxH
#   scripts/box-resolution.sh native              # set to the connected display's native mode
#
# NOTE: setting leaves the box in the mode it started in. If it started in game
# mode, Steam is restarted there and the new resolution is live for the next
# game launch. Verify a specific game with `pnpm`-style inspection or by reading
# back with `box-resolution.sh get`.
set -uo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
arg="${1:-}"
host="${2:-steammachine}"
SSH_OPTS=(-o ConnectTimeout=8 -o BatchMode=yes)

usage() {
  echo "usage: $0 <get | WIDTHxHEIGHT | 1080p | 1440p | 4k | native> [host]" >&2
  exit 2
}
[ -n "$arg" ] || usage

# ---- resolve the requested resolution to a WIDTHxHEIGHT string --------------
# 'native' is resolved on the box from the connected display's current mode.
resolve_res() {
  case "$1" in
    get)   echo get ;;
    1080p) echo 1920x1080 ;;
    1440p) echo 2560x1440 ;;
    4k|4K) echo 3840x2160 ;;
    native)
      # kscreen-doctor -o prints the enabled output's active mode as WxH@hz;
      # take the WxH of the first enabled connector. Falls back to 4k if it
      # cannot be read (the Steam Machine's panel is 2160p).
      local n
      n="$(ssh "${SSH_OPTS[@]}" "$host" \
        'kscreen-doctor -o 2>/dev/null | grep -iE "enabled" -A20 | grep -oE "[0-9]{3,4}x[0-9]{3,4}" | head -1' 2>/dev/null)"
      echo "${n:-3840x2160}"
      ;;
    [0-9]*x[0-9]*) echo "$1" ;;
    *) usage ;;
  esac
}

RES="$(resolve_res "$arg")"

# localconfig path glob (one per Steam account on the box). The active account
# is whichever game-mode logs into; editing every localconfig that already
# carries the key covers it without having to parse loginusers.vdf here.
LC_GLOB='/home/deck/.local/share/Steam/userdata/*/config/localconfig.vdf'

read_current() {
  ssh "${SSH_OPTS[@]}" "$host" \
    "grep -hoE '\"GameResolutionGlobal\"[[:space:]]*\"[0-9x]+\"' $LC_GLOB 2>/dev/null | grep -oE '[0-9]+x[0-9]+' | sort -u | tr '\n' ' '"
}

# ---- get --------------------------------------------------------------------
if [ "$RES" = get ]; then
  cur="$(read_current)"
  echo "box-resolution: GameResolutionGlobal on $host = ${cur:-<unset - never configured>}"
  exit 0
fi

echo "box-resolution: target GameResolutionGlobal = $RES  (host: $host)"

# ---- set: desktop -> stop Steam -> edit -> restore mode ---------------------
start_mode="$("$DIR/box-mode.sh" status "$host" 2>/dev/null | grep -oE 'in (game|desktop) mode' | awk '{print $2}')"
: "${start_mode:=game}"
echo "box-resolution: box started in ${start_mode} mode"

if ! "$DIR/box-mode.sh" desktop "$host"; then
  echo "box-resolution: could not switch $host to desktop mode - aborting (nothing edited)" >&2
  exit 1
fi

# Stop Steam so the edit persists (game-mode Steam would clobber it; a running
# desktop Steam rewrites localconfig on exit too). Graceful shutdown first, then
# an EXACT-name kill of stragglers - never `pkill -f steam`, which would also
# match this very ssh command line.
echo "box-resolution: stopping Steam so the edit persists ..."
ssh "${SSH_OPTS[@]}" "$host" '
  export XDG_RUNTIME_DIR=/run/user/1000 DISPLAY=:0 WAYLAND_DISPLAY=wayland-0 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus
  steam -shutdown >/dev/null 2>&1
  for i in $(seq 1 20); do pgrep -x steam >/dev/null 2>&1 || break; sleep 1; done
  pkill -9 -x steam 2>/dev/null; pkill -9 -x steamwebhelper 2>/dev/null; sleep 2
  pgrep -x steam >/dev/null 2>&1 && echo STEAM_STILL_UP || echo steam_stopped' 2>&1 | tail -1

# Edit every localconfig that already carries the key. Back up once (.rigbak),
# then replace only the value inside the "GameResolutionGlobal" "..." pair.
echo "box-resolution: setting GameResolutionGlobal=$RES ..."
ssh "${SSH_OPTS[@]}" "$host" "
  changed=0
  for lc in $LC_GLOB; do
    [ -f \"\$lc\" ] || continue
    grep -q '\"GameResolutionGlobal\"' \"\$lc\" || continue
    cp \"\$lc\" \"\$lc.rigbak\"
    sed -i 's/\(\"GameResolutionGlobal\"[[:space:]]*\"\)[0-9x]*\"/\1$RES\"/' \"\$lc\"
    changed=\$((changed+1))
  done
  echo \"edited \$changed localconfig(s)\"
" 2>&1 | tail -1

# ---- return to the starting mode -------------------------------------------
# Back to game mode (the common case) means a fresh Steam reads the new value
# and it is live for the next game launch.
if [ "$start_mode" = game ]; then
  "$DIR/box-mode.sh" game "$host" || {
    echo "box-resolution: edit applied, but could not return $host to game mode - do it manually (box-mode.sh game)" >&2
    exit 1
  }
fi

echo "box-resolution: done - GameResolutionGlobal is now: $(read_current)"
