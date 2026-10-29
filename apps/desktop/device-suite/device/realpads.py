"""The real controllers on the device (two DualSense, Steam Controller pucks): seen, never pressed.

There is no retroactive "last button" source on this device (facts, section 6), so `lastButtonAt` only knows
presses since the helper started: it reads the real pads' evdev nodes (read-only, no grab) from then on.
Only button presses count: a DualSense's sticks drift constantly, so axes are ignored. Only nodes of real
gamepads are watched: a non-empty `uniq` (Steam's virtual pads and the fakes have none), with gamepad buttons
(which leaves out the touchpad, motion sensor and headset-jack nodes)."""
import fcntl
import struct
import threading
import time
from dataclasses import dataclass

EV_KEY = 1
# BTN_JOYSTICK (0x120) .. BTN_THUMBR (0x13e): joystick and gamepad buttons. Mouse buttons, BTN_TOUCH (0x14a)
# and keyboard keys are outside it.
GAMEPAD_KEY_RANGE = range(0x120, 0x13F)
# The ioctl that makes a reader's event timestamps CLOCK_MONOTONIC instead of CLOCK_REALTIME (facts, section 9).
EVIOCSCLOCKID = 0x400445A0
RESCAN_S = 2.0


class WatchUnavailable(Exception):
    pass


@dataclass(frozen=True)
class Node:
    path: str
    name: str
    uniq: str
    keys: frozenset


def is_real_gamepad(node: Node) -> bool:
    return bool(node.uniq) and any(k in GAMEPAD_KEY_RANGE for k in node.keys)


class EvdevBackend:
    """python-evdev, imported lazily."""

    def __init__(self):
        import evdev  # noqa: F401  (raises here, not at import of this module, when it is missing)

        self._evdev = evdev

    def list_nodes(self) -> list[Node]:
        out = []
        for path in self._evdev.list_devices():
            try:
                dev = self._evdev.InputDevice(path)
            except OSError:
                continue
            try:
                keys = frozenset(dev.capabilities().get(EV_KEY, []))
                out.append(Node(path, dev.name or '', dev.uniq or '', keys))
            finally:
                dev.close()
        return out

    def open(self, node: Node):
        dev = self._evdev.InputDevice(node.path)
        fcntl.ioctl(dev.fd, EVIOCSCLOCKID, struct.pack('i', time.CLOCK_MONOTONIC))
        try:
            for e in dev.read_loop():
                yield e.type, e.code, e.value, e.timestamp() * 1000.0
        finally:
            dev.close()


class RealPads:
    def __init__(self, backend, clock=None, spawn=None, unavailable: str | None = None):
        self._backend = backend
        self._unavailable = unavailable
        self._spawn = spawn or self._spawn_thread
        self._lock = threading.Lock()
        self._last: float | None = None
        self._readers: set[str] = set()
        self._errors: dict[str, str] = {}
        self._stop = threading.Event()

    def _check(self) -> None:
        if self._unavailable:
            raise WatchUnavailable(f'real pad watch unavailable: {self._unavailable}')

    # ---- ops
    def list(self) -> list[dict]:
        self._check()
        return [{'node': n.path, 'name': n.name, 'uniq': n.uniq} for n in self._backend.list_nodes() if n.uniq]

    def last_button_at(self) -> dict:
        self._check()
        with self._lock:
            return {'at': self._last}

    def status(self) -> dict:
        with self._lock:
            return {'watching': len(self._readers), 'errors': dict(self._errors)}

    # ---- watching
    def watched_nodes(self) -> list[Node]:
        return [n for n in self._backend.list_nodes() if is_real_gamepad(n)]

    def scan(self) -> None:
        """Starts a reader for every real gamepad node that has none yet."""
        for node in self.watched_nodes():
            with self._lock:
                if node.path in self._readers:
                    continue
                self._readers.add(node.path)
            self._spawn(node)

    def consume(self, node: Node, events) -> None:
        """Reads one node's events until they end (the pad went away) and records button presses."""
        try:
            for etype, code, value, ts_ms in events:
                if etype == EV_KEY and value == 1 and code in GAMEPAD_KEY_RANGE:
                    with self._lock:
                        if self._last is None or ts_ms > self._last:
                            self._last = ts_ms
        except OSError:
            pass  # unplugged: ends this reader quietly
        except Exception as e:  # noqa: BLE001
            with self._lock:
                self._errors[node.path] = str(e)
        finally:
            with self._lock:
                self._readers.discard(node.path)

    def _spawn_thread(self, node: Node) -> None:
        def run():
            try:
                events = self._backend.open(node)
            except Exception as e:  # noqa: BLE001
                with self._lock:
                    self._errors[node.path] = str(e)
                    self._readers.discard(node.path)
                return
            self.consume(node, events)

        threading.Thread(target=run, daemon=True, name=f'realpad-{node.path}').start()

    def start(self) -> None:
        """Watches now and keeps looking for pads that connect later."""
        if self._unavailable:
            return

        def loop():
            while not self._stop.is_set():
                try:
                    self.scan()
                except Exception as e:  # noqa: BLE001
                    with self._lock:
                        self._errors['scan'] = str(e)
                self._stop.wait(RESCAN_S)

        self.scan()
        threading.Thread(target=loop, daemon=True, name='realpads-scan').start()

    def stop(self) -> None:
        self._stop.set()


def create() -> RealPads:
    try:
        rp = RealPads(EvdevBackend())
    except ImportError as e:
        return RealPads(None, unavailable=f'python-evdev is not available ({e})')
    return rp
