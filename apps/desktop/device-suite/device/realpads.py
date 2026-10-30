"""The real controllers on the device (two DualSense, Steam Controller pucks): seen, never pressed.

There is no retroactive "last button" source on this device (facts, section 6), so `lastButtonAt` only knows
presses since the helper started: it reads the real pads' evdev nodes (read-only, no grab) from then on.
Only button presses count: a DualSense's sticks drift constantly, so axes are ignored. Only nodes of real
gamepads are watched: a non-empty `uniq` (Steam's virtual pads and the fakes have none), with gamepad buttons
(which leaves out the touchpad, motion sensor and headset-jack nodes)."""
import errno
import fcntl
import os
import re
import struct
import threading
import time
from dataclasses import dataclass

EV_KEY = 1
# BTN_JOYSTICK (0x120) .. BTN_THUMBR (0x13e): joystick and gamepad buttons, and BTN_DPAD_UP..RIGHT (0x220..0x223):
# a pad whose d-pad is buttons (hid-nintendo). Mouse buttons, BTN_TOUCH (0x14a) and keyboard keys are outside it.
GAMEPAD_KEY_RANGES = (range(0x120, 0x13F), range(0x220, 0x224))


def is_gamepad_key(code: int) -> bool:
    return any(code in r for r in GAMEPAD_KEY_RANGES)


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
    #: set when the node exists but could not be classified: a gap in the watch, never a node that is "not there"
    error: str | None = None


def is_real_gamepad(node: Node) -> bool:
    return not node.error and bool(node.uniq) and any(is_gamepad_key(k) for k in node.keys)


SYSFS_INPUT = '/sys/class/input'
_WORD_BITS = 64  # capabilities/key is printed in unsigned longs; the device is x86_64


def parse_key_caps(text: str) -> frozenset:
    """The key codes in a sysfs `capabilities/key` file: hex words, most significant first."""
    words = text.split()
    keys = set()
    for index, word in enumerate(reversed(words)):
        value = int(word, 16)
        for bit in range(_WORD_BITS):
            if value >> bit & 1:
                keys.add(index * _WORD_BITS + bit)
    return frozenset(keys)


class EvdevBackend:
    """Nodes are classified from sysfs (world-readable), without opening them; python-evdev, imported lazily,
    only opens the ones that are real gamepads. So a node that cannot be opened cannot vanish from the listing
    on the way: it is listed, then fails to open, and that is a gap."""

    def __init__(self, evdev_module=None, sysfs: str = SYSFS_INPUT):
        if evdev_module is None:
            import evdev as evdev_module  # raises here, not at import of this module, when it is missing
        self._evdev = evdev_module
        self._sysfs = sysfs

    def _event_names(self) -> list[str]:
        return sorted(n for n in os.listdir(self._sysfs) if re.fullmatch(r'event\d+', n))

    def _read(self, name: str, rel: str) -> str:
        with open(os.path.join(self._sysfs, name, 'device', rel), encoding='utf-8', errors='replace') as f:
            return f.read().strip()

    def list_nodes(self) -> list[Node]:
        out = []
        for name in self._event_names():
            path = f'/dev/input/{name}'
            try:
                out.append(Node(path, self._read(name, 'name'), self._read(name, 'uniq'), parse_key_caps(self._read(name, 'capabilities/key'))))
            except FileNotFoundError as e:
                if os.path.isdir(os.path.join(self._sysfs, name)):
                    out.append(Node(path, '', '', frozenset(), error=f'{type(e).__name__}: {e}'))
                # else it was unplugged between the listing and the read
            except (OSError, ValueError) as e:
                out.append(Node(path, '', '', frozenset(), error=f'{type(e).__name__}: {e}'))
        return out

    def open(self, node: Node):
        """Opens the node and sets its clock now, so a failure (permission, a vanished node) is raised to the
        caller instead of surfacing inside the reader. Returns the event iterator."""
        dev = self._evdev.InputDevice(node.path)
        try:
            fcntl.ioctl(dev.fd, EVIOCSCLOCKID, struct.pack('i', time.CLOCK_MONOTONIC))
        except BaseException:
            dev.close()
            raise

        def events():
            try:
                for e in dev.read_loop():
                    yield e.type, e.code, e.value, e.timestamp() * 1000.0
            finally:
                dev.close()

        return events()


class RealPads:
    def __init__(self, backend, clock=None, spawn=None, unavailable: str | None = None):
        self._backend = backend
        self._unavailable = unavailable
        self._spawn = spawn or self._spawn_thread
        self._lock = threading.Lock()
        self._last: float | None = None
        self._readers: set[str] = set()
        self._errors: dict[str, str] = {}
        #: nodes that could not be opened, or whose reader broke, and are still there: there is a gap in the watch
        self._failed: set[str] = set()
        self._stop = threading.Event()

    def _check(self) -> None:
        if self._unavailable:
            raise WatchUnavailable(f'real pad watch unavailable: {self._unavailable}')

    # ---- ops
    def list(self) -> list[dict]:
        self._check()
        nodes = self._backend.list_nodes()
        bad = [n for n in nodes if n.error]
        if bad:
            raise WatchUnavailable('could not classify every input node (' + '; '.join(f'{n.path}: {n.error}' for n in bad) + ')')
        return [{'node': n.path, 'name': n.name, 'uniq': n.uniq} for n in nodes if n.uniq]

    def last_button_at(self) -> dict:
        """Presses since the helper started. Raises unless every real gamepad node is being read: a node that
        could not be watched would make "no presses" mean nothing."""
        self._check()
        self.scan()
        nodes = self._backend.list_nodes()
        with self._lock:
            present = [n.path for n in nodes if is_real_gamepad(n)]
            unclassified = [n.path for n in nodes if n.error]
            missing = [p for p in present if p not in self._readers or p in self._failed] + unclassified
            if missing:
                why = '; '.join(f'{p}: {self._errors.get(p, "not being read")}' for p in missing)
                raise WatchUnavailable(f'could not watch every real controller ({why})')
            return {'at': self._last, 'watching': len(present)}

    def status(self) -> dict:
        with self._lock:
            return {'watching': len(self._readers), 'errors': dict(self._errors)}

    # ---- watching
    def watched_nodes(self) -> list[Node]:
        return [n for n in self._backend.list_nodes() if is_real_gamepad(n)]

    def scan(self) -> None:
        """Starts a reader for every real gamepad node that has none yet. The node is opened here, so a failure
        is recorded against the node (and keeps `last_button_at` from answering) rather than lost in a thread."""
        listed = self._backend.list_nodes()
        nodes = [n for n in listed if is_real_gamepad(n)]
        with self._lock:
            self._failed &= {n.path for n in listed}  # a node that went away is not a gap in the watch
            for n in listed:
                if n.error:  # it exists and could not be classified: it may be a gamepad nobody is reading
                    self._errors[n.path] = n.error
                    self._failed.add(n.path)
        for node in nodes:
            with self._lock:
                if node.path in self._readers:
                    continue
            try:
                events = self._backend.open(node)
            except Exception as e:  # noqa: BLE001
                with self._lock:
                    self._errors[node.path] = f'{type(e).__name__}: {e}'
                    self._failed.add(node.path)
                continue
            with self._lock:
                self._readers.add(node.path)
                self._errors.pop(node.path, None)
            self._spawn(node, events)

    def consume(self, node: Node, events) -> None:
        """Reads one node's events until they end and records button presses."""
        try:
            for etype, code, value, ts_ms in events:
                if etype == EV_KEY and value == 1 and is_gamepad_key(code):
                    with self._lock:
                        if self._last is None or ts_ms > self._last:
                            self._last = ts_ms
        except OSError as e:
            if e.errno != errno.ENODEV:  # ENODEV is the pad being unplugged; anything else is a gap in the watch
                with self._lock:
                    self._errors[node.path] = f'{type(e).__name__}: {e}'
                    self._failed.add(node.path)
        except Exception as e:  # noqa: BLE001
            with self._lock:
                self._errors[node.path] = f'{type(e).__name__}: {e}'
                self._failed.add(node.path)
        finally:
            with self._lock:
                self._readers.discard(node.path)

    def _spawn_thread(self, node: Node, events) -> None:
        threading.Thread(target=self.consume, args=(node, events), daemon=True, name=f'realpad-{node.path}').start()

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

        try:
            self.scan()
        except Exception as e:  # noqa: BLE001
            with self._lock:
                self._errors['scan'] = str(e)
        threading.Thread(target=loop, daemon=True, name='realpads-scan').start()

    def stop(self) -> None:
        self._stop.set()


def create() -> RealPads:
    try:
        rp = RealPads(EvdevBackend())
    except ImportError as e:
        return RealPads(None, unavailable=f'python-evdev is not available ({e})')
    return rp
