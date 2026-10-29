"""Loadkit's on-device test channel: one JSON line per event on a Unix socket in the runtime dir
(src/shared/test-channel.ts). The helper relays every line as `{"ev":"channel","event":...}`."""
import json
import os
import socket
import threading
import time

NOT_REACHABLE = 'test channel not reachable'
POLL_S = 0.05


class ChannelNotReachable(Exception):
    def __init__(self):
        super().__init__(NOT_REACHABLE)


def socket_path(env=None) -> str:
    env = os.environ if env is None else env
    runtime = env.get('XDG_RUNTIME_DIR') or f'/run/user/{os.getuid()}'
    return f'{runtime}/loadkit-test-channel.sock'


def _lines(buf: bytearray):
    while True:
        i = buf.find(b'\n')
        if i < 0:
            return
        line = bytes(buf[:i])
        del buf[: i + 1]
        yield line


def _parse(line: bytes):
    try:
        event = json.loads(line)
    except ValueError:
        return None
    return event if isinstance(event, dict) else None


class Channel:
    def __init__(self, path: str, emit):
        self._path = path
        self._emit = emit
        self._lock = threading.Lock()
        self._gen = 0
        self._sock: socket.socket | None = None

    def connect(self, timeoutMs: float) -> dict:
        """Polls until Loadkit's socket accepts and says hello. A stale socket file (left by a killed Loadkit)
        refuses the connection, so it is retried until the file is replaced. Replaces any earlier connection."""
        with self._lock:
            self._gen += 1
            gen = self._gen
        self._drop()
        deadline = time.monotonic() + timeoutMs / 1000.0
        while True:
            attempt = self._attempt(deadline)
            if attempt is not None:
                sock, pending, hello, carry = attempt
                with self._lock:
                    if gen != self._gen:  # a newer connect superseded this one
                        sock.close()
                        raise ChannelNotReachable()
                    self._sock = sock
                # Everything up to the hello is relayed in order, then the reader carries on.
                for event in pending:
                    self._emit(event)
                threading.Thread(target=self._read, args=(sock, gen, carry), daemon=True, name='test-channel').start()
                return {'hello': hello}
            if time.monotonic() >= deadline:
                raise ChannelNotReachable()
            time.sleep(POLL_S)

    def _attempt(self, deadline: float):
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            sock.settimeout(max(0.05, min(1.0, deadline - time.monotonic())))
            sock.connect(self._path)
            buf = bytearray()
            seen = []
            while True:
                left = deadline - time.monotonic()
                if left <= 0:
                    raise socket.timeout()
                sock.settimeout(left)
                chunk = sock.recv(65536)
                if not chunk:
                    raise ConnectionError('closed before hello')
                buf += chunk
                for line in _lines(buf):
                    event = _parse(line)
                    if event is None:
                        continue
                    seen.append(event)
                    if event.get('t') == 'hello':
                        sock.settimeout(None)
                        return sock, seen, event, bytes(buf)
        except (OSError, ConnectionError):
            sock.close()
            return None

    def _read(self, sock: socket.socket, gen: int, carry: bytes) -> None:
        buf = bytearray(carry)
        try:
            while True:
                for line in _lines(buf):
                    event = _parse(line)
                    if event is not None and gen == self._gen:
                        self._emit(event)
                chunk = sock.recv(65536)
                if not chunk:
                    return
                buf += chunk
        except OSError:
            return

    def _drop(self) -> None:
        with self._lock:
            sock, self._sock = self._sock, None
        if sock is not None:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            sock.close()

    def close(self) -> None:
        with self._lock:
            self._gen += 1
        self._drop()
