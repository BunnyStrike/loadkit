"""Steam's console log, for what Steam was told to do (ExecuteSteamURL) and what it refused (AppError_*).

A mark is a byte offset into the log. The log has no timestamps we can use, so `waitFor` tails it at a 20 ms
poll and stamps `at` (CLOCK_MONOTONIC ms) when the poll reads the line: accurate to one poll."""
import os
import re
import time

from clock import mono_ms

LOG_PATH = os.path.expanduser('~/.local/share/Steam/logs/console_log.txt')
POLL_S = 0.02
_URL = re.compile(r'steam://[^\s"\'<>)]+')


class SteamLogTimeout(Exception):
    pass


def urls_in(lines):
    out = []
    for line in lines:
        if 'ExecuteSteamURL' in line:
            m = _URL.search(line)
            if m:
                out.append(m.group(0))
    return out


class SteamLog:
    def __init__(self, path=LOG_PATH, clock=mono_ms, sleep=time.sleep):
        self.path = path
        self._clock = clock
        self._sleep = sleep

    def _size(self) -> int:
        try:
            return os.path.getsize(self.path)
        except OSError:
            return 0

    def _read_from(self, offset: int, complete_only: bool) -> bytes:
        try:
            with open(self.path, 'rb') as f:
                size = os.fstat(f.fileno()).st_size
                # A log that is shorter than the mark was rotated or truncated: it is all new.
                f.seek(offset if offset <= size else 0)
                data = f.read()
        except OSError:
            return b''
        if complete_only:
            end = data.rfind(b'\n')
            data = data[: end + 1] if end >= 0 else b''
        return data

    def _lines(self, offset: int, complete_only: bool) -> list[str]:
        text = self._read_from(offset, complete_only).decode('utf-8', errors='replace')
        return [l for l in text.splitlines() if l.strip()]

    def mark(self) -> dict:
        return {'mark': self._size()}

    def since(self, mark) -> dict:
        lines = self._lines(int(mark), complete_only=False)
        return {
            'lines': lines,
            'urls': urls_in(lines),
            'appErrors': [l for l in lines if 'AppError' in l],
        }

    def wait_for(self, mark, pattern: str, timeoutMs: float) -> dict:
        rx = re.compile(pattern, re.I)
        offset = int(mark)
        deadline = self._clock() + timeoutMs
        while True:
            for line in self._lines(offset, complete_only=True):
                if rx.search(line):
                    return {'at': self._clock(), 'line': line}
            if self._clock() >= deadline:
                raise SteamLogTimeout(f'steamlog.waitFor timed out waiting for /{pattern}/')
            self._sleep(POLL_S)
