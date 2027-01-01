"""Who has the controller, from gamescope's root window on :0.

`GAMESCOPE_FOCUSABLE_WINDOWS` is a flat list of (window, app id, pid) triples; `GAMESCOPE_FOCUSED_WINDOW` names
one of them. Steam's own UI is app 769. Same reading as src/main/gamepad/game-gate.ts `gamescopeFront`."""
import re
import subprocess
import threading
import time

from clock import mono_ms

DISPLAY = ':0'
#: How often a wait or the watch thread looks. A focus change is stamped when a look first sees it, so this (plus the
#: few ms an xprop takes) is how late a handback's clock can start: it must stay well under a frame.
WATCH_POLL_S = 0.01
HISTORY_MAX = 4000


class FocusTimeout(Exception):
    pass


def parse_focus(xprop: str) -> dict:
    focused = re.search(r'^GAMESCOPE_FOCUSED_WINDOW\(CARDINAL\) = (\d+)$', xprop, re.M)
    window = int(focused.group(1)) if focused and focused.group(1) != '0' else None
    listed = re.search(r'^GAMESCOPE_FOCUSABLE_WINDOWS\(CARDINAL\) = ([\d, ]+)$', xprop, re.M)
    triples = [int(n) for n in listed.group(1).replace(' ', '').split(',') if n] if listed else []
    app = pid = None
    if window is not None:
        for i in range(0, len(triples) - 2, 3):
            if triples[i] == window:
                app, pid = triples[i + 1], triples[i + 2]
                break
        prop = re.search(r'^GAMESCOPE_FOCUSED_APP\(CARDINAL\) = (\d+)$', xprop, re.M)
        if prop:
            app = int(prop.group(1))
    return {'window': window, 'app': app, 'pid': pid}


def run_xprop() -> str:
    r = subprocess.run(
        ['xprop', '-root', '-display', DISPLAY, 'GAMESCOPE_FOCUSED_WINDOW', 'GAMESCOPE_FOCUSED_APP', 'GAMESCOPE_FOCUSABLE_WINDOWS'],
        capture_output=True, text=True, timeout=3,
    )
    return r.stdout


def _same(a: dict, b: dict) -> bool:
    return (a['window'], a['app'], a['pid']) == (b['window'], b['app'], b['pid'])


class Focus:
    """Reads gamescope's focus, and remembers when it changed. Every look (a wait's, or the watch thread's) that finds a
    different focus adds an entry `{window, app, pid, at}`, `at` being when that look returned: an upper bound for the
    change, within one poll of it. `wait(since=…)` and `at(t)` answer from that history, so the time of a change does not
    depend on when the caller got round to asking."""

    def __init__(self, xprop=run_xprop, clock=mono_ms, sleep=time.sleep, poll_s=WATCH_POLL_S):
        self._xprop = xprop
        self._clock = clock
        self._sleep = sleep
        self._poll_s = poll_s
        self._history: list[dict] = []
        self._lock = threading.Lock()
        self._thread = None
        self._stop = threading.Event()

    def read(self) -> dict:
        return parse_focus(self._xprop())

    def poll_once(self) -> tuple[dict, float]:
        """One look: (focus, when the look returned). A change is added to the history."""
        info = self.read()
        # Stamped when the read returns: xprop takes a few ms, so this is within about one poll of the change.
        seen = self._clock()
        with self._lock:
            if not self._history or not _same(self._history[-1], info):
                self._history.append({**info, 'at': seen})
                del self._history[:-HISTORY_MAX]
        return info, seen

    def history(self) -> list[dict]:
        with self._lock:
            return list(self._history)

    def at(self, t: float) -> dict:
        """Who had focus at `t`: the last entry at or before it. Before the history began (or when nothing watched) it
        is a live read, marked `live`, because nothing else is known."""
        with self._lock:
            prior = [e for e in self._history if e['at'] <= t]
        if prior:
            e = prior[-1]
            return {'window': e['window'], 'app': e['app'], 'pid': e['pid'], 'live': False}
        return {**self.read(), 'live': True}

    # ---- the watch thread
    def watch(self) -> dict:
        with self._lock:
            if self._thread is None or not self._thread.is_alive():
                self._stop.clear()
                self._thread = threading.Thread(target=self._run, name='focus-watch', daemon=True)
                self._thread.start()
        return {'watching': True}

    def unwatch(self) -> dict:
        with self._lock:
            thread = self._thread
            self._thread = None
        self._stop.set()
        if thread is not None:
            thread.join(timeout=2)
        return {'watching': False}

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                self.poll_once()
            except Exception:  # noqa: BLE001  (a failed look is just a missing sample)
                pass
            self._sleep(self._poll_s)

    # ---- waiting
    def wait(self, pid=None, app=None, timeoutMs=5000, since=None, accept=None) -> dict:
        """Returns once the pid or app has focus. With `since` (a CLOCK_MONOTONIC ms), only focus from then on counts, and
        `at` is when it was first seen: from the history when a watch (or an earlier wait) already saw the change, else
        by looking here. A focus that was already in force at `since` answers `since` itself. `accept` also has to agree
        with the pid: while a game opens, gamescope can name its app with Steam's own window still in front."""
        if pid is None and app is None:
            raise ValueError('focus.wait needs a pid or an app')

        def matches(e):
            named = (pid is not None and e['pid'] == pid) or (app is not None and e['app'] == app)
            return named and (accept is None or (e['pid'] is not None and accept(e['pid'])))

        deadline = self._clock() + timeoutMs
        while True:
            info, seen = self.poll_once()
            if since is None:
                if matches(info):
                    return {**info, 'at': seen}
            else:
                hist = self.history()
                before = [e for e in hist if e['at'] <= since]
                candidates = ([{**before[-1], 'at': since}] if before else []) + [e for e in hist if e['at'] > since]
                for e in candidates:
                    if matches(e):
                        return {'window': e['window'], 'app': e['app'], 'pid': e['pid'], 'at': e['at']}
            if seen >= deadline:
                raise FocusTimeout(f'focus.wait timed out (focus is pid {info["pid"]}, app {info["app"]})')
            self._sleep(self._poll_s)
