"""Puts the device back when the runner is gone. Armed with a RestorePlan by the runner; restores when stdin
closes, when no request has arrived for `graceMs`, when the helper is signalled (TERM/HUP/INT, see helper.py),
and, from a second detached process (`GuardProcess`), when the helper dies without restoring (SIGKILL, a crash).

The steps are the same as runner/cleanup.ts, in the same order (restore-steps.json pins the names): a step that
fails never stops the rest, and the lock stays when anything failed (like cleanup.ts), so the next run is refused
until someone looks at the device. Every path in the plan must be the one the suite uses: the plan comes from the
Mac, but this process deletes files and moves a link, so it refuses anything else (`Pins`).

Two restores never run at once (a file lock), and a second one finds nothing left to do."""
import contextlib
import datetime
import fcntl
import importlib
import json
import os
import re
import select
import subprocess
import sys
import threading
import time
from dataclasses import dataclass

if __name__ == '__main__':
    # Started as `python3 -I watchdog.py --guard`: isolated mode does not put this folder on sys.path.
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from clock import mono_ms  # noqa: E402

CLEANUP_FILE = '/tmp/loadkit-device-suite.cleanup.json'
RESTORE_LOCK_FILE = '/tmp/loadkit-device-suite.restore.lock'
RELEASE_URL = 'steam://forceinputappid/0'
#: A suite build as the runner installs it: `Loadkit-<version>-suite-<12 hex of its sha256>.AppImage`, directly under ~/Applications.
SUITE_APPIMAGE = re.compile(r'^Loadkit-[^/]+-suite-[0-9a-f]{12}\.AppImage$')
PLAN_KEYS = ('linkTarget', 'flagFile', 'noLaunchFile', 'manualGamesFile', 'probeGameId', 'lockFile')
CHECK_S = 0.25
GUARD_POLL_S = 1.0


@dataclass(frozen=True)
class Pins:
    """The only locations (and id) a restore plan may name; from runner/context.ts and manual-games.ts."""

    user_data: str = '/home/deck/.config/@novalite/loadkit-desktop'
    lock_file: str = '/tmp/loadkit-device-suite.lock'
    app_link: str = '/home/deck/Loadkit-0.1.0.AppImage'
    applications_dir: str = '/home/deck/Applications'
    probe_game_id: str = 'loadkit-device-suite-probe'

    @property
    def flag_file(self) -> str:
        return f'{self.user_data}/test-channel'

    @property
    def no_launch_file(self) -> str:
        """While this and the flag file both exist, Loadkit refuses every launch (src/shared/test-channel.ts)."""
        return f'{self.user_data}/test-channel-no-launch'

    @property
    def manual_games_file(self) -> str:
        return f'{self.user_data}/loadkit/manual-games.json'

    @property
    def link_record(self) -> str:
        """What the app link pointed at before the run (written by the runner's install, removed when the link is back), so a link
        left on a suite build by a reboot can be put right without the runner. Next to the link, which is James's file too."""
        return f'{self.app_link}.device-suite-original'


def validate_plan(plan, pins: Pins) -> None:
    if not isinstance(plan, dict) or any(not isinstance(plan.get(k), str) or not plan[k] for k in PLAN_KEYS):
        raise ValueError(f'watchdog.arm needs a restore plan with {", ".join(PLAN_KEYS)}')
    for key, want in (
        ('flagFile', pins.flag_file),
        ('noLaunchFile', pins.no_launch_file),
        ('lockFile', pins.lock_file),
        ('manualGamesFile', pins.manual_games_file),
        ('probeGameId', pins.probe_game_id),
    ):
        if plan[key] != want:
            raise ValueError(f'restore plan {key} must be {want}, not {plan[key]!r}')
    target = plan['linkTarget']
    base = os.path.basename(target)
    if os.path.normpath(target) != target or not target.startswith(pins.applications_dir.rstrip('/') + '/'):
        raise ValueError(f'restore plan linkTarget must be a file under {pins.applications_dir}/, not {target!r}')
    if '-suite-' in base:
        raise ValueError(f'restore plan linkTarget {target!r} is a suite build, not the install to restore')
    if not os.path.isfile(target):
        raise ValueError(f'restore plan linkTarget {target!r} is not an existing file')
    installed = plan.get('installedPath')
    if installed is not None and not is_suite_appimage(installed, pins):
        raise ValueError(f'restore plan installedPath must be a suite build directly under {pins.applications_dir}/, not {installed!r}')


def is_suite_appimage(path, pins: Pins) -> bool:
    """Only this exact kind of file is ever deleted: `Loadkit-<version>-suite-<12 hex>.AppImage` directly under ~/Applications."""
    return (
        isinstance(path, str)
        and os.path.normpath(path) == path
        and os.path.dirname(path) == pins.applications_dir.rstrip('/')
        and bool(SUITE_APPIMAGE.match(os.path.basename(path)))
    )


def _remove_file(path: str) -> None:
    try:
        os.remove(path)
    except FileNotFoundError:
        pass


def _same_list(a_text: str, b) -> bool:
    try:
        return json.loads(a_text) == b
    except ValueError:
        return False


def _remove_probe_game(file: str, probe_id: str) -> None:
    """Removes the entry with this id and nothing else. A file that never existed stays absent, one without
    the entry is not touched, one that is not a JSON list is an error and left as it is. Replaced atomically:
    the file is James's real game list.

    A file the suite itself made (no `.device-suite-backup`: a backup is taken whenever a file was there) that is left
    holding nothing is removed again, so an absent manual-games.json stays absent. The backup is removed once the file
    matches it again; one that no longer matches (the list changed during the run) is kept."""
    try:
        with open(file, encoding='utf-8') as f:
            text = f.read()
    except FileNotFoundError:
        return
    try:
        games = json.loads(text)
    except ValueError:
        games = None
    if not isinstance(games, list):
        raise ValueError(f'{file} is not a JSON list, so it was left as it is')
    kept = [g for g in games if not (isinstance(g, dict) and g.get('id') == probe_id)]
    if len(kept) == len(games):
        return
    backup = f'{file}.device-suite-backup'
    if not kept and not os.path.lexists(backup):
        _remove_file(file)
        return
    tmp = f'{file}.device-suite-tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(json.dumps(kept, separators=(',', ':'), ensure_ascii=False))
        f.flush()
        os.fsync(f.fileno())
    try:
        os.chmod(tmp, os.stat(file).st_mode & 0o7777)
    except OSError:
        pass
    os.replace(tmp, file)
    try:
        with open(backup, encoding='utf-8') as f:
            if _same_list(f.read(), kept):
                _remove_file(backup)
    except FileNotFoundError:
        pass


def _restore_link(link: str, target: str) -> None:
    if not target:
        raise ValueError('the restore plan has no linkTarget')
    if os.path.lexists(link) and not os.path.islink(link):
        raise ValueError(f'{link} is not a symlink, so it was not replaced')
    tmp = f'{link}.device-suite-tmp'
    _remove_file(tmp)
    os.symlink(target, tmp)
    os.replace(tmp, link)


def _restore_app_link(pins: Pins, plan: dict) -> None:
    """The link back to the original; then, only if that worked, the record of the original and the suite build this run
    installed (an exact, pinned path: never anything else)."""
    _restore_link(pins.app_link, plan['linkTarget'])
    _remove_file(pins.link_record)
    installed = plan.get('installedPath')
    if installed is not None and is_suite_appimage(installed, pins):
        _remove_file(installed)


@contextlib.contextmanager
def _file_lock(path):
    try:
        f = open(path, 'a')
    except OSError:
        yield  # no lock file to be had; the restore is more important than excluding a second one
        return
    try:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield
    finally:
        f.close()  # releases the lock


class Watchdog:
    def __init__(self, stop_processes, steam_url, unplug_pads, pins=None, cleanup_file=CLEANUP_FILE, clock=mono_ms,
                 on_expire=None, guard=None, restore_lock_file=RESTORE_LOCK_FILE):
        self._stop_processes = stop_processes
        self._steam_url = steam_url
        self._unplug_pads = unplug_pads
        self._pins = pins or Pins()
        self._cleanup_file = cleanup_file
        self._clock = clock
        self._on_expire = on_expire
        self._guard = guard
        self._restore_lock_file = restore_lock_file
        self._lock = threading.Lock()
        self._restore_lock = threading.Lock()
        self._plan: dict | None = None
        self._grace_ms = 0.0
        self._deadline = 0.0
        self._monitor: threading.Thread | None = None

    # ---- ops
    def arm(self, plan, graceMs) -> dict:
        validate_plan(plan, self._pins)
        if isinstance(graceMs, bool) or not isinstance(graceMs, (int, float)) or graceMs <= 0:
            raise ValueError('watchdog.arm needs graceMs > 0')
        with self._lock:
            # The guard is told under the same lock that changes the plan, so a concurrent arm and disarm cannot
            # leave it armed while this process is not. It hears first: if it cannot start, the run must not
            # begin unprotected.
            if self._guard is not None:
                self._guard.send({'t': 'arm', 'plan': plan, 'graceMs': graceMs})
            # Arming again is the keepalive: the plan is refreshed and the grace timer starts over.
            self._plan = dict(plan)
            self._grace_ms = float(graceMs)
            self._deadline = self._clock() + self._grace_ms
        return {}

    def disarm(self) -> dict:
        with self._lock:
            was = self._plan is not None
            self._plan = None
            if was and self._guard is not None:
                self._guard.send({'t': 'disarm'}, spawn=False)
        return {}

    def touch(self) -> None:
        """Any request is a sign the runner is alive."""
        with self._lock:
            if self._plan is not None:
                self._deadline = self._clock() + self._grace_ms

    # ---- the triggers
    def check_expiry(self) -> bool:
        with self._lock:
            expired = self._plan is not None and self._clock() > self._deadline
        if not expired:
            return False
        self.restore('grace-expired')
        if self._on_expire:
            self._on_expire()
        return True

    def start_monitor(self) -> None:
        def loop():
            while True:
                time.sleep(CHECK_S)
                if self.check_expiry():
                    return

        self._monitor = threading.Thread(target=loop, daemon=True, name='watchdog')
        self._monitor.start()

    def on_stdin_closed(self):
        """None when nothing was armed (a normal end: the runner already restored and disarmed)."""
        return self.restore('stdin-closed')

    # ---- the restore
    def restore(self, reason: str):
        with self._restore_lock, _file_lock(self._restore_lock_file):
            with self._lock:
                plan, self._plan = self._plan, None
            if plan is None:
                return None
            pins = self._pins
            steps: list[dict] = []

            def step(name, fn):
                try:
                    fn()
                    steps.append({'name': name, 'ok': True})
                except Exception as e:  # noqa: BLE001
                    steps.append({'name': name, 'ok': False, 'error': str(e) or type(e).__name__})

            step('stop-processes', self._stop_processes)
            step('release-steam-input', lambda: self._steam_url(RELEASE_URL))
            step('unplug-fake-pads', self._unplug_pads)
            step('remove-no-launch-file', lambda: _remove_file(pins.no_launch_file))
            step('remove-flag-file', lambda: _remove_file(pins.flag_file))
            step('remove-probe-game', lambda: _remove_probe_game(pins.manual_games_file, pins.probe_game_id))
            step('restore-app-link', lambda: _restore_app_link(pins, plan))
            if all(s['ok'] for s in steps):
                step('remove-lock', lambda: _remove_file(pins.lock_file))
            else:
                steps.append({'name': 'remove-lock', 'ok': False, 'error': 'kept: a restore failed, so the next run is refused until the device is checked'})
            result = {
                'ok': all(s['ok'] for s in steps),
                'reason': reason,
                'at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
                'steps': steps,
            }
            try:
                with open(self._cleanup_file, 'w', encoding='utf-8') as f:
                    json.dump(result, f, indent=2)
            except OSError:
                pass  # the restore is what matters; the file is the record
            # A restore that finished tells the guard to stand down; one that failed leaves it armed, so it
            # gets another go when the helper goes away.
            if result['ok'] and self._guard is not None:
                with self._lock:
                    # Not if the runner armed again while this ran: that plan still needs its guard.
                    if self._plan is None:
                        self._guard.send({'t': 'done'}, spawn=False)
            return result


class GuardProcess:
    """A tiny second process, detached (its own session), started the first time the watchdog is armed. It holds
    the plan the helper sent over a pipe and restores the device, with the same Watchdog, if the helper goes
    away without having restored or disarmed: the pipe reaches EOF (any death, SIGKILL included) or the helper's
    pid is gone."""

    def __init__(self, helper_pid=None, env=None, script=None, popen=subprocess.Popen, test_deps=None):
        self._pid = helper_pid or os.getpid()
        self._env = env
        self._script = script or os.path.abspath(__file__)
        self._popen = popen
        #: "module:function" for the guard to take its restore steps from; only the tests pass it (never the environment)
        self._test_deps = test_deps
        self._proc = None
        self._lock = threading.Lock()

    def send(self, message: dict, spawn: bool = True) -> None:
        with self._lock:
            if self._proc is not None and self._proc.poll() is not None:
                self._proc = None
            if self._proc is None:
                if not spawn:
                    return
                env = {**os.environ, **(self._env or {})}
                argv = [sys.executable, '-I', self._script, '--guard', str(self._pid)]
                if self._test_deps:
                    argv += ['--test-deps', self._test_deps]
                try:
                    self._proc = self._popen(
                        argv,
                        stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                        start_new_session=True, env=env,
                    )
                except OSError as e:
                    raise RuntimeError(f'could not start the detached watchdog: {e}') from e
            try:
                self._proc.stdin.write((json.dumps(message) + '\n').encode())
                self._proc.stdin.flush()
            except (BrokenPipeError, OSError) as e:
                self._proc = None
                if spawn:
                    raise RuntimeError(f'the detached watchdog is not listening: {e}') from e

    def pid(self):
        return self._proc.pid if self._proc else None

    def close(self) -> None:
        """Lets go of the pipe without a `done`: the guard sees EOF, and restores if still armed."""
        with self._lock:
            proc, self._proc = self._proc, None
        if proc is not None:
            try:
                proc.stdin.close()
            except OSError:
                pass


def real_deps(pads=None) -> dict:
    """What a restore does on the device. The guard runs these in its own process: it has no fake pads of its
    own (the kernel removed the helper's when it died), so its unplug step only checks none are left."""
    import pads as pads_mod
    import procs
    import steam

    manager = pads or pads_mod.PadManager()
    return {
        'stop_processes': lambda: procs.stop_all([procs.LOADKIT_PROCESS, procs.GAME_PROCESS]),
        'steam_url': lambda url: steam.steam_url(url),
        'unplug_pads': manager.release_all,
    }


def _load_deps(spec=None) -> dict:
    """The guard's restore steps: the real ones, unless the tests passed `--test-deps module:function` on its
    command line. Nothing in the environment can change them."""
    if not spec:
        return real_deps()
    module, _, func = spec.partition(':')
    return getattr(importlib.import_module(module), func)()


def guard_main(helper_pid: int, stdin_fd: int = 0, deps: dict | None = None, test_deps=None) -> int:
    """The guard's loop. Returns after it has restored (or had nothing to restore)."""
    wd = Watchdog(**(deps if deps is not None else _load_deps(test_deps)))
    plan, grace = None, 0
    buf = b''
    eof = False
    while not eof:
        ready, _, _ = select.select([stdin_fd], [], [], GUARD_POLL_S)
        if not ready:
            try:
                os.kill(helper_pid, 0)
            except ProcessLookupError:
                break
            except PermissionError:
                pass
            continue
        chunk = os.read(stdin_fd, 65536)
        if not chunk:
            eof = True
            break
        buf += chunk
        while b'\n' in buf:
            line, buf = buf.split(b'\n', 1)
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if msg.get('t') == 'arm':
                plan, grace = msg.get('plan'), msg.get('graceMs')
            elif msg.get('t') in ('disarm', 'done'):
                plan = None
    if plan is None:
        return 0
    try:
        wd.arm(plan, grace)
        result = wd.restore('helper-died')
    except Exception as e:  # noqa: BLE001
        print(f'guard restore failed: {e}', file=sys.stderr)
        return 1
    return 0 if result is None or result['ok'] else 1


if __name__ == '__main__':
    if len(sys.argv) in (3, 5) and sys.argv[1] == '--guard' and (len(sys.argv) == 3 or sys.argv[3] == '--test-deps'):
        sys.exit(guard_main(int(sys.argv[2]), test_deps=sys.argv[4] if len(sys.argv) == 5 else None))
    print('usage: watchdog.py --guard <helper pid> (started by helper.py)', file=sys.stderr)
    sys.exit(2)
