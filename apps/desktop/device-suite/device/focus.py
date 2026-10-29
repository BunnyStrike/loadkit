"""Who has the controller, from gamescope's root window on :0.

`GAMESCOPE_FOCUSABLE_WINDOWS` is a flat list of (window, app id, pid) triples; `GAMESCOPE_FOCUSED_WINDOW` names
one of them. Steam's own UI is app 769. Same reading as src/main/gamepad/game-gate.ts `gamescopeFront`."""
import re
import subprocess
import time

from clock import mono_ms

DISPLAY = ':0'
POLL_S = 0.02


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


class Focus:
    def __init__(self, xprop=run_xprop, clock=mono_ms, sleep=time.sleep):
        self._xprop = xprop
        self._clock = clock
        self._sleep = sleep

    def read(self) -> dict:
        return parse_focus(self._xprop())

    def wait(self, pid=None, app=None, timeoutMs=5000) -> dict:
        if pid is None and app is None:
            raise ValueError('focus.wait needs a pid or an app')
        deadline = self._clock() + timeoutMs
        last = None
        while True:
            info = self.read()
            # Stamped when the read returns: xprop takes a few ms, and the poll is 20 ms, so this is within
            # about one poll of the change.
            seen = self._clock()
            last = info
            if (pid is not None and info['pid'] == pid) or (app is not None and info['app'] == app):
                return {**info, 'at': seen}
            if seen >= deadline:
                raise FocusTimeout(f'focus.wait timed out (focus is pid {last["pid"]}, app {last["app"]})')
            self._sleep(POLL_S)
