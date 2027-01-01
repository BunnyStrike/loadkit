"""Finding, killing and waiting for processes on the device.

What the helper will find or signal is decided here, by the executable, not by a pattern alone. A pattern
(`LOADKIT_PROCESS`, `GAME_PROCESS`, `RUNNING_GAME_PROCESS`, or a scenario's own) is a filter over the command
line; a process is only returned or signalled if it is also *ours*: it, or one of its ancestors, is

  - `reaper` or `steam-launch-wrapper` (argv[0] or /proc/<pid>/exe): Steam's launcher of a game, Loadkit's own
    shortcut included, and everything those start (Half-Life's engine, a game Loadkit started under Steam);
  - a Loadkit AppImage (`Loadkit-*.AppImage`), or anything under its mount `/tmp/.mount_Loadki*/`: Loadkit's main
    process and its Chromium children, and everything Loadkit starts (the web-app kiosk, a manual or Epic game);
  - `python` running a script named `probe_game.py` (the suite's probe game, however it was started);
  - one of Steam's own runtime programs (`steam-runtime-*`, `pressure-vessel*`: the launch client and supervisor a
    Proton game runs under, with no `reaper` in the list) whose command line has `SteamLaunch AppId=<id>`, the id
    not being Loadkit's own: that game, and everything it starts.

So `readlink ~/Loadkit-0.1.0.AppImage`, `tail -f probe_game.py`, `watch ...`, `sudo ... bash -c ...` and
`python3 -c "...Loadkit-0.1.0.AppImage..."` from someone's ssh session are never found, whatever their text says,
and never signalled. Shells and ssh wrappers are skipped on top of that. What each pattern name matches:

  LOADKIT_PROCESS      the command line names a Loadkit AppImage, Loadkit's userData dir, or its mounted
                       main binary, and the process is ours (above): Loadkit's reaper/wrapper, its AppImage
                       runtime, its main process and its Chromium children.
  GAME_PROCESS         the command line has `SteamLaunch AppId=` (any Steam launch, Loadkit's own included) or
                       `probe_game.py`, and the process is ours: Steam launchers and the probe game.
  RUNNING_GAME_PROCESS GAME_PROCESS without Loadkit's own launch (`AppId=3219050300`); a Proton game's runtime
                       launcher and supervisor count as well as a `reaper`.
"""
import os
import re
import signal as signal_mod
import time

from clock import mono_ms

# Mirrors runner/context.ts (test_probe_and_sync.py fails if they drift): the watchdog restores the device
# with these, without the runner.
LOADKIT_PROCESS = r'--user-data-dir=\S*loadkit-desktop|Loadkit-[^ ]*\.AppImage|/tmp/\.mount_[^ /]*/Loadkit( |$)'
GAME_PROCESS = r'SteamLaunch AppId=|probe_game\.py'

#: Where processes are read from. A variable so tests can point it at a fake /proc.
PROC_ROOT = '/proc'

# A shell, or an ssh hop, whose command line only *mentions* the AppImage or the probe game (another session
# running `readlink ~/Loadkit-0.1.0.AppImage`) is not that process; matching it would get it SIGKILLed.
_NEVER_MATCH = {'bash', 'sh', 'zsh', 'dash', 'sshd', 'sshd-session', 'tailscaled', 'ssh'}

_LAUNCHERS = {'reaper', 'steam-launch-wrapper'}
#: Steam's runtime programs that carry a Proton game's `SteamLaunch AppId=` instead of a `reaper`.
_RUNTIME_PROGRAM = re.compile(r'(steam-runtime-|pressure-vessel|pv-)[\w.-]*')
#: Loadkit's own Steam shortcut (runner/context.ts); its tree is Loadkit's, not "a game".
_LOADKIT_APP_ID = '3219050300'
# The only interpreter flags allowed before the script name; `-c` and `-m` run something that is not a script.
_PYTHON_PLAIN_FLAGS = {'-I', '-E', '-s', '-S', '-u', '-B', '-O', '-OO', '-P', '-q', '-v', '-b', '-d'}
_MAX_ANCESTORS = 32


class ExitTimeout(Exception):
    pass


class NotOurs(Exception):
    pass


def _argv0_name(cmdline: str) -> str:
    first = cmdline.split(' ', 1)[0]
    name = os.path.basename(first).lstrip('-').rstrip(':')
    return name


def _read(path: str):
    try:
        with open(path, 'rb') as f:
            return f.read()
    except OSError:
        return None


def _argv(pid: int, root: str):
    raw = _read(os.path.join(root, str(pid), 'cmdline'))
    if not raw:
        return None
    parts = raw.split(b'\0')
    if parts and parts[-1] == b'':
        parts.pop()
    return [p.decode('utf-8', errors='replace') for p in parts] or None


def _exe(pid: int, root: str):
    try:
        return os.readlink(os.path.join(root, str(pid), 'exe'))
    except OSError:
        return None


def _ppid(pid: int, root: str):
    raw = _read(os.path.join(root, str(pid), 'stat'))
    if not raw:
        return None
    text = raw.decode('utf-8', errors='replace')
    try:
        return int(text[text.rindex(')') + 2:].split(' ')[1])
    except (ValueError, IndexError):
        return None


def _path_is_ours(path) -> bool:
    if not path:
        return False
    base = os.path.basename(path)
    return base in _LAUNCHERS or bool(re.fullmatch(r'Loadkit-.*\.AppImage', base)) or bool(re.match(r'/tmp/\.mount_Loadki[^/]*/', path))


def _runs_probe_game(argv) -> bool:
    if not argv or not re.fullmatch(r'python[\d.]*', os.path.basename(argv[0])):
        return False
    for arg in argv[1:]:
        if arg in _PYTHON_PLAIN_FLAGS:
            continue
        if arg.startswith('-'):
            return False
        return os.path.basename(arg) == 'probe_game.py'
    return False


def _steam_launch_app_id(argv):
    """The id after `SteamLaunch AppId=`, as separate arguments, or inside one (the supervisor gets the whole launch as
    the script of a `/bin/sh -c`), else None."""
    for i, arg in enumerate(argv):
        if arg == 'SteamLaunch' and i + 1 < len(argv):
            m = re.fullmatch(r'AppId=(\d+)', argv[i + 1])
        else:
            m = re.search(r'(?<!\S)SteamLaunch AppId=(\d+)(?!\S)', arg)
        if m:
            return m.group(1)
    return None


def _runs_steam_game(argv, exe) -> bool:
    """One of Steam's runtime programs launching a game that is not Loadkit (see the module docstring)."""
    names = (os.path.basename(argv[0]).lstrip('-'), os.path.basename(exe or ''))
    if not any(_RUNTIME_PROGRAM.fullmatch(n) for n in names if n):
        return False
    app_id = _steam_launch_app_id(argv[1:])
    return app_id is not None and app_id != _LOADKIT_APP_ID


def executable_is_ours(argv, exe) -> bool:
    """The allowlist, for one process (see the module docstring)."""
    return bool(argv) and (_path_is_ours(argv[0]) or _path_is_ours(exe) or _runs_probe_game(argv) or _runs_steam_game(argv, exe))


def is_ours(pid: int, proc_root=None) -> bool:
    """True when the process, or one of its ancestors, passes the executable allowlist."""
    root = proc_root or PROC_ROOT
    seen = set()
    cur = pid
    for _ in range(_MAX_ANCESTORS):
        if cur is None or cur <= 1 or cur in seen:
            return False
        seen.add(cur)
        argv = _argv(cur, root)
        if argv is None:
            return False
        if executable_is_ours(argv, _exe(cur, root)):
            return True
        cur = _ppid(cur, root)
    return False


def is_game(pid: int, proc_root=None) -> bool:
    """Ours, and not Loadkit's own process: what can be a game's window."""
    argv = _argv(pid, proc_root or PROC_ROOT)
    return bool(argv) and not re.search(LOADKIT_PROCESS, ' '.join(argv)) and is_ours(pid, proc_root)


def describe(pid: int, proc_root=None) -> str:
    argv = _argv(pid, proc_root or PROC_ROOT)
    return ' '.join(argv)[:200] if argv else 'unreadable'


def ancestors(pid: int, proc_root: str = '/proc') -> set[int]:
    """`pid` and its parents up to init, from /proc/<pid>/stat."""
    out = set()
    while pid and pid > 1 and pid not in out:
        out.add(pid)
        pid = _ppid(pid, proc_root)
    return out


def find(pattern: str, proc_root=None, exclude=None, self_pid=None) -> list[int]:
    """Pids whose command line (NULs turned into spaces) matches `pattern` (Python `re`, so lookahead works)
    and that are ours (module docstring). Never the helper itself or its ancestors (the ssh session it runs
    under), and never a shell or ssh wrapper."""
    root = proc_root or PROC_ROOT
    rx = re.compile(pattern)
    skip = set(exclude) if exclude is not None else ancestors(self_pid if self_pid is not None else os.getpid(), root)
    found = []
    try:
        entries = os.listdir(root)
    except OSError:
        return []
    for entry in entries:
        if not entry.isdigit():
            continue
        pid = int(entry)
        if pid in skip:
            continue
        raw = _read(os.path.join(root, entry, 'cmdline'))
        if not raw:
            continue  # kernel thread, or gone
        cmdline = raw.replace(b'\0', b' ').decode('utf-8', errors='replace').strip()
        if not cmdline or _argv0_name(cmdline) in _NEVER_MATCH:
            continue
        if rx.search(cmdline) and is_ours(pid, root):
            found.append(pid)
    return sorted(found)


def parse_signal(sig) -> int:
    if isinstance(sig, int):
        return signal_mod.Signals(sig)
    name = str(sig).upper()
    if not name.startswith('SIG'):
        name = 'SIG' + name
    try:
        return signal_mod.Signals[name]
    except KeyError:
        raise ValueError(f'unknown signal: {sig}') from None


def _send(pid: int, number, allow, root) -> dict:
    """Signals `pid` after checking, once more and as late as possible, that it is still ours (the pid may have
    been reused). With pidfd the check and the signal are about the same process even if the pid is reused
    in between; without it the check comes straight before the signal."""
    if hasattr(os, 'pidfd_open') and hasattr(signal_mod, 'pidfd_send_signal'):
        try:
            fd = os.pidfd_open(pid)
        except ProcessLookupError:
            return {'at': mono_ms(), 'gone': True}
        try:
            if not allow(pid):
                raise NotOurs(f'refusing to signal pid {pid}: it is not Loadkit, a Steam game or the probe game ({describe(pid, root)})')
            at = mono_ms()
            try:
                signal_mod.pidfd_send_signal(fd, number)
            except ProcessLookupError:
                return {'at': at, 'gone': True}
            return {'at': at}
        finally:
            os.close(fd)
    if not allow(pid):
        raise NotOurs(f'refusing to signal pid {pid}: it is not Loadkit, a Steam game or the probe game ({describe(pid, root)})')
    at = mono_ms()
    try:
        os.kill(pid, number)
    except ProcessLookupError:
        return {'at': at, 'gone': True}
    return {'at': at}


def kill(pid: int, sig, allow=None, proc_root=None) -> dict:
    """`{at}` (monotonic ms just before the signal). A pid that is already gone is success: `{at, gone: true}`.
    A process that is not ours is refused with an error."""
    pid = int(pid)
    if pid <= 1 or pid == os.getpid():
        raise ValueError(f'refusing to signal pid {pid}')
    number = parse_signal(sig)
    root = proc_root or PROC_ROOT
    if _is_gone(pid, root):
        return {'at': mono_ms(), 'gone': True}
    return _send(pid, number, allow or (lambda p: is_ours(p, root)), root)


def _is_gone(pid: int, proc_root=None) -> bool:
    proc_root = proc_root or PROC_ROOT
    if not os.path.isdir(proc_root):
        # No /proc (the tests on a Mac): a signal-0 probe cannot see zombies, but it is enough there.
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        except PermissionError:
            return False
        return False
    raw = _read(os.path.join(proc_root, str(pid), 'stat'))
    if raw is None:
        return True
    text = raw.decode('utf-8', errors='replace')
    # A zombie has exited; its parent just has not reaped it.
    return text[text.rindex(')') + 2:][:1] in ('Z', 'X')


def exited(pid: int, timeoutMs: float, reaper=None, poll_s: float = 0.005) -> dict:
    """Returns `{at}` (monotonic ms, to within one poll) when the process is gone or a zombie.
    `reaper` is a subprocess.Popen to reap, for tests that own the child."""
    pid = int(pid)
    deadline = time.monotonic() + timeoutMs / 1000.0
    while True:
        if reaper is not None:
            reaper.poll()
        if _is_gone(pid) or (reaper is not None and reaper.returncode is not None):
            return {'at': mono_ms()}
        if time.monotonic() >= deadline:
            raise ExitTimeout(f'pid {pid} did not exit within {int(timeoutMs)} ms')
        time.sleep(poll_s)


def stop_all(patterns, term_wait_s: float = 5.0, find=find, allow=None) -> None:
    """The same quit the runner's cleanup does: SIGTERM, then SIGKILL after a few seconds. Every pid and every
    pattern is tried; the failures are reported together."""
    failures = []
    for pattern in patterns:
        try:
            pids = find(pattern)
        except Exception as e:  # noqa: BLE001
            failures.append(str(e))
            continue
        for pid in pids:
            try:
                _stop_pid(pid, term_wait_s, allow)
            except Exception as e:  # noqa: BLE001
                failures.append(str(e))
    if failures:
        raise RuntimeError('; '.join(failures))


def _stop_pid(pid: int, term_wait_s: float, allow=None) -> None:
    kill(pid, 'SIGTERM', allow=allow)
    try:
        exited(pid, term_wait_s * 1000)
        return
    except ExitTimeout:
        pass
    kill(pid, 'SIGKILL', allow=allow)
    try:
        exited(pid, 3000)
    except ExitTimeout:
        raise RuntimeError(f'pid {pid} did not exit after SIGKILL') from None
