"""Finding, killing and waiting for processes on the device."""
import os
import re
import signal as signal_mod
import time

from clock import mono_ms

# Mirrors runner/context.ts (test_probe_and_sync.py fails if they drift): the watchdog restores the device
# with these, without the runner.
LOADKIT_PROCESS = r'--user-data-dir=\S*loadkit-desktop|Loadkit-[^ ]*\.AppImage|/tmp/\.mount_[^ /]*/Loadkit( |$)'
GAME_PROCESS = r'SteamLaunch AppId=|probe_game\.py'

# A shell, or an ssh hop, whose command line only *mentions* the AppImage or the probe game (another session
# running `readlink ~/Loadkit-0.1.0.AppImage`) is not that process; matching it would get it SIGKILLed.
_NEVER_MATCH = {'bash', 'sh', 'zsh', 'dash', 'sshd', 'sshd-session', 'tailscaled', 'ssh'}


class ExitTimeout(Exception):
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


def ancestors(pid: int, proc_root: str = '/proc') -> set[int]:
    """`pid` and its parents up to init, from /proc/<pid>/stat."""
    out = set()
    while pid > 1 and pid not in out:
        out.add(pid)
        raw = _read(os.path.join(proc_root, str(pid), 'stat'))
        if not raw:
            break
        text = raw.decode('utf-8', errors='replace')
        try:
            pid = int(text[text.rindex(')') + 2:].split(' ')[1])
        except (ValueError, IndexError):
            break
    return out


def find(pattern: str, proc_root: str = '/proc', exclude=None, self_pid=None) -> list[int]:
    """Pids whose command line (NULs turned into spaces) matches `pattern` (Python `re`, so lookahead works).
    Never the helper itself or its ancestors (the ssh session it runs under), and never a shell or ssh wrapper."""
    rx = re.compile(pattern)
    skip = set(exclude) if exclude is not None else ancestors(self_pid if self_pid is not None else os.getpid(), proc_root)
    found = []
    try:
        entries = os.listdir(proc_root)
    except OSError:
        return []
    for entry in entries:
        if not entry.isdigit():
            continue
        pid = int(entry)
        if pid in skip:
            continue
        raw = _read(os.path.join(proc_root, entry, 'cmdline'))
        if not raw:
            continue  # kernel thread, or gone
        cmdline = raw.replace(b'\0', b' ').decode('utf-8', errors='replace').strip()
        if not cmdline or _argv0_name(cmdline) in _NEVER_MATCH:
            continue
        if rx.search(cmdline):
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


def kill(pid: int, sig) -> dict:
    pid = int(pid)
    if pid <= 1 or pid == os.getpid():
        raise ValueError(f'refusing to signal pid {pid}')
    number = parse_signal(sig)
    at = mono_ms()
    try:
        os.kill(pid, number)
    except ProcessLookupError:
        return {'at': at, 'gone': True}
    return {'at': at}


def _is_gone(pid: int, proc_root: str = '/proc') -> bool:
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


def stop_all(patterns, term_wait_s: float = 5.0, find=find) -> None:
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
                _stop_pid(pid, term_wait_s)
            except Exception as e:  # noqa: BLE001
                failures.append(str(e))
    if failures:
        raise RuntimeError('; '.join(failures))


def _stop_pid(pid: int, term_wait_s: float) -> None:
    kill(pid, 'SIGTERM')
    try:
        exited(pid, term_wait_s * 1000)
        return
    except ExitTimeout:
        pass
    kill(pid, 'SIGKILL')
    try:
        exited(pid, 3000)
    except ExitTimeout:
        raise RuntimeError(f'pid {pid} did not exit after SIGKILL') from None
