"""Puts the device back when the runner is gone. Armed with a RestorePlan by the runner; restores when stdin
closes, or when no request has arrived for `graceMs`. The steps are the same as runner/cleanup.ts, in the order
the task brief gives: a step that fails never stops the rest, and the lock stays when anything failed (like
cleanup.ts), so the next run is refused until someone looks at the device."""
import datetime
import json
import os
import threading
import time

from clock import mono_ms

CLEANUP_FILE = '/tmp/loadkit-device-suite.cleanup.json'
APP_LINK = '/home/deck/Loadkit-0.1.0.AppImage'
RELEASE_URL = 'steam://forceinputappid/0'
PLAN_KEYS = ('linkTarget', 'flagFile', 'manualGamesFile', 'probeGameId', 'lockFile')
CHECK_S = 0.25


def _remove_file(path: str) -> None:
    try:
        os.remove(path)
    except FileNotFoundError:
        pass


def _remove_probe_game(file: str, probe_id: str) -> None:
    """Removes the entry with this id and nothing else. A file that never existed stays absent, one without
    the entry is not touched, one that is not a JSON list is an error and left as it is. Replaced atomically:
    the file is James's real game list."""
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


def _restore_link(link: str, target: str) -> None:
    if not target:
        raise ValueError('the restore plan has no linkTarget')
    if os.path.lexists(link) and not os.path.islink(link):
        raise ValueError(f'{link} is not a symlink, so it was not replaced')
    tmp = f'{link}.device-suite-tmp'
    _remove_file(tmp)
    os.symlink(target, tmp)
    os.replace(tmp, link)


class Watchdog:
    def __init__(self, stop_processes, steam_url, unplug_pads, app_link=APP_LINK, cleanup_file=CLEANUP_FILE, clock=mono_ms, on_expire=None):
        self._stop_processes = stop_processes
        self._steam_url = steam_url
        self._unplug_pads = unplug_pads
        self._app_link = app_link
        self._cleanup_file = cleanup_file
        self._clock = clock
        self._on_expire = on_expire
        self._lock = threading.Lock()
        self._restore_lock = threading.Lock()
        self._plan: dict | None = None
        self._grace_ms = 0.0
        self._deadline = 0.0
        self._monitor: threading.Thread | None = None

    # ---- ops
    def arm(self, plan, graceMs) -> dict:
        if not isinstance(plan, dict) or any(not isinstance(plan.get(k), str) or not plan[k] for k in PLAN_KEYS):
            raise ValueError(f'watchdog.arm needs a restore plan with {", ".join(PLAN_KEYS)}')
        if isinstance(graceMs, bool) or not isinstance(graceMs, (int, float)) or graceMs <= 0:
            raise ValueError('watchdog.arm needs graceMs > 0')
        with self._lock:
            # Arming again is the keepalive: the plan is refreshed and the grace timer starts over.
            self._plan = dict(plan)
            self._grace_ms = float(graceMs)
            self._deadline = self._clock() + self._grace_ms
        return {}

    def disarm(self) -> dict:
        with self._lock:
            self._plan = None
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
        with self._restore_lock:
            with self._lock:
                plan, self._plan = self._plan, None
            if plan is None:
                return None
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
            step('remove-flag-file', lambda: _remove_file(plan['flagFile']))
            step('remove-probe-game', lambda: _remove_probe_game(plan['manualGamesFile'], plan['probeGameId']))
            step('restore-app-link', lambda: _restore_link(self._app_link, plan['linkTarget']))
            if all(s['ok'] for s in steps):
                step('remove-lock', lambda: _remove_file(plan['lockFile']))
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
            return result
