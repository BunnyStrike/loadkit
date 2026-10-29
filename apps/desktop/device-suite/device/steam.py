"""Things done through Steam and gamescope: `steam://` URLs and screenshots."""
import os
import subprocess
import time

LOADKIT_RUNGAMEID_URL = 'steam://rungameid/13825715762712543232'


class SteamUrlRefused(Exception):
    pass


def _send(url: str) -> None:
    # Same call Loadkit itself uses (src/main/steam/force-input.ts).
    r = subprocess.run(['steam', '-ifrunning', url], capture_output=True, text=True, timeout=20)
    if r.returncode != 0:
        raise RuntimeError(f'steam -ifrunning {url} failed ({r.returncode}): {r.stderr.strip()}')


def steam_url(url: str, find_loadkit, run=_send) -> dict:
    """Never sends Loadkit's own rungameid while Loadkit is running: Steam answers with AppError_16 and a
    notification that takes the controller."""
    if not isinstance(url, str) or not url.startswith('steam://'):
        raise ValueError(f'not a steam:// url: {url!r}')
    if url.rstrip('/').startswith(LOADKIT_RUNGAMEID_URL):
        pids = find_loadkit()
        if pids:
            raise SteamUrlRefused(f'Loadkit is already running (pid {", ".join(map(str, pids))}); refusing {url}')
    run(url)
    return {}


def screenshot(path: str, run=None, timeout_s: float = 8.0, poll_s: float = 0.1) -> dict:
    """`gamescopectl screenshot` returns at once and the PNG appears 0.3-0.75 s later and grows; wait until its size is stable."""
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
