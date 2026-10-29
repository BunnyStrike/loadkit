"""Things done through Steam and gamescope: `steam://` URLs and screenshots."""
import os
import re
import subprocess
import time
from urllib.parse import unquote

import procs

LOADKIT_RUNGAMEID_URL = 'steam://rungameid/13825715762712543232'
LOADKIT_GAME_ID = 13825715762712543232
LOADKIT_APP_ID = 3219050300
# Steam URLs that start an app. Loadkit's own, while Loadkit runs, raises AppError_16 and a notification that
# takes the controller (facts and spec).
_LAUNCH_VERBS = {'rungameid', 'run', 'launch', 'rungame', 'runsafe'}


class SteamUrlRefused(Exception):
    pass


def launches_loadkit(url: str) -> bool:
    """Whether a steam:// URL would start Loadkit's own shortcut, whatever its case, verb or number form
    (decimal or 0x hex, its 64-bit game id or its 32-bit app id, extra path or query)."""
    text = unquote(url).strip().lower()
    m = re.match(r'^steam:/+([a-z]+)/*(.*)$', text)
    if not m or m.group(1) not in _LAUNCH_VERBS:
        return False
    for token in re.split(r'[/?&#=\s]+', m.group(2)):
        if not token:
            continue
        if re.fullmatch(r'0x[0-9a-f]+', token):
            value = int(token, 16)
        elif token.isdigit():
            value = int(token, 10)  # base 10 whatever the leading zeros: int(token, 0) refuses '013825...'
        else:
            continue
        if value in (LOADKIT_GAME_ID, LOADKIT_APP_ID):
            return True
    return False


def _send(url: str) -> None:
    # Same call Loadkit itself uses (src/main/steam/force-input.ts).
    r = subprocess.run(['steam', '-ifrunning', url], capture_output=True, text=True, timeout=20)
    if r.returncode != 0:
        raise RuntimeError(f'steam -ifrunning {url} failed ({r.returncode}): {r.stderr.strip()}')


def steam_url(url: str, find_loadkit=None, run=None) -> dict:
    """Never starts Loadkit's own shortcut while any Loadkit process exists. `find_loadkit` defaults to
    procs.find over LOADKIT_PROCESS (the executable-checked finder); `run` defaults to `steam -ifrunning`."""
    if not isinstance(url, str) or not url.lower().startswith('steam://'):
        raise ValueError(f'not a steam:// url: {url!r}')
    if launches_loadkit(url):
        pids = (find_loadkit or (lambda: procs.find(procs.LOADKIT_PROCESS)))()
        if pids:
            raise SteamUrlRefused(f'Loadkit is already running (pid {", ".join(map(str, pids))}); refusing {url}')
    (run or _send)(url)
    return {}


SCREENSHOT_DIR = '/tmp/loadkit-device-suite'


def screenshot(path: str, run=None, timeout_s: float = 8.0, poll_s: float = 0.1, directory: str = SCREENSHOT_DIR) -> dict:
    """`gamescopectl screenshot` returns at once and the PNG appears 0.3-0.75 s later and grows; wait until its size is stable.
    Only under the helper's own folder: the path is removed first, so it must never be something else's."""
    if not isinstance(path, str) or not os.path.normpath(path).startswith(directory.rstrip('/') + '/') or '..' in path.split('/'):
        raise ValueError(f'screenshots go under {directory}/, not {path!r}')
    if os.path.exists(path):
        os.remove(path)
    (run or (lambda: subprocess.run(['gamescopectl', 'screenshot', path], capture_output=True, text=True, timeout=10, check=True)))()
    deadline = time.monotonic() + timeout_s
    last = -1
    while time.monotonic() < deadline:
        size = os.path.getsize(path) if os.path.exists(path) else 0
        if size > 0 and size == last:
            return {'path': path}
        last = size
        time.sleep(poll_s)
    raise RuntimeError(f'screenshot did not appear at {path}')
