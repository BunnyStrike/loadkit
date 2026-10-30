"""The suite's fake gamepads (uinput). Only these are ever pressed; the real DualSense and the Steam Controller
pucks are never opened for writing.

A fake pad carries `phys = PHYS_PREFIX/<tag>` in sysfs, so any leftover can be found. The kernel removes a
uinput pad when the process that made it exits, so a crashed helper cannot leave one behind."""
import math
import os
import threading
import time

import models as models_mod
from clock import mono_ms, sleep_until
from models import BUTTON_NAMES, DIRECTIONS, MODELS, STEAM_MODELS, Model

PHYS_PREFIX = 'loadkit-device-suite'
SYSFS_INPUT = '/sys/class/input'
DEV_INPUT = '/dev/input'
STEAM_VIRTUAL_IDS = (0x28DE, 0x11FF)
STEAM_NODE_WAIT_S = 2.0
STEAM_NODE_POLL_S = 0.02
DEFAULT_HOLD_MS = 40
GUIDE_DEFAULT_HOLD_MS = 100
# A Guide press of 0.9 s opened Steam's Power dialog (facts, section 2): keep Guide presses short.
GUIDE_MAX_HOLD_MS = 200
MAX_HOLD_MS = 5000
# A press scheduled further ahead than this is a mistake, and the call would hold a worker thread that long.
MAX_AT_AHEAD_MS = 10_000


class PadError(Exception):
    pass


def phys_for(tag: str) -> str:
    return f'{PHYS_PREFIX}/{tag}'


def _timer(delay_s, fn):
    t = threading.Timer(delay_s, fn)
    t.daemon = True
    t.start()
    return t


def _evdev_uinput(model: Model, phys: str):
    """A python-evdev UInput for `model`. evdev is imported here, so the module loads without it."""
    import evdev
    from evdev import AbsInfo, UInput, ecodes

    caps = {
        ecodes.EV_KEY: models_mod.key_codes(model),
        ecodes.EV_ABS: [(code, AbsInfo(*spec)) for code, spec in model.axes],
    }
    return UInput(caps, name=model.name, vendor=model.vendor, product=model.product, version=0x0110, bustype=ecodes.BUS_USB, phys=phys)


class _Pad:
    def __init__(self, tag, model_key, model, ui, raw_node, steam_node):
        self.tag = tag
        self.model_key = model_key
        self.model = model
        self.ui = ui
        self.raw_node = raw_node
        self.steam_node = steam_node
        self.lock = threading.Lock()
        self.closed = False
        #: control -> token of the press that holds it, so a stale key-up never frees a newer press
        self.held: dict[tuple, object] = {}
        self.timers: list = []


class PadManager:
    def __init__(self, uinput_factory=_evdev_uinput, sysfs=SYSFS_INPUT, clock=mono_ms, sleep=time.sleep, schedule=_timer, models=None):
        self._factory = uinput_factory
        self._sysfs = sysfs
        self._clock = clock
        self._sleep = sleep
        self._schedule = schedule
        self._models = models if models is not None else MODELS
        #: how long past the hold `waitUp` waits for the key-up before giving up
        self._up_wait_s = 2.0
        self._pads: dict[str, _Pad] = {}
        self._lock = threading.Lock()

    # ---- sysfs
    def _devices(self) -> dict[str, dict]:
        """event node -> {name, phys, vendor, product} for every input device."""
        out = {}
        try:
            entries = os.listdir(self._sysfs)
        except OSError:
            return out
        for entry in entries:
            if not entry.startswith('event'):
                continue
            base = os.path.join(self._sysfs, entry, 'device')

            def read(rel, base=base):
                try:
                    with open(os.path.join(base, rel)) as f:
                        return f.read().strip()
                except OSError:
                    return ''

            def hexint(s):
                try:
                    return int(s, 16)
                except ValueError:
                    return None

            out[f'{DEV_INPUT}/{entry}'] = {
                'name': read('name'), 'phys': read('phys'),
                'vendor': hexint(read('id/vendor')), 'product': hexint(read('id/product')),
            }
        return out

    def leftovers(self) -> list[str]:
        """Event nodes of fake pads (by phys) that exist right now."""
        return sorted(n for n, d in self._devices().items() if d['phys'].startswith(PHYS_PREFIX))

    def _find_steam_node(self, before: set[str]):
        deadline = self._clock() + STEAM_NODE_WAIT_S * 1000
        while True:
            for node, d in sorted(self._devices().items()):
                if node not in before and (d['vendor'], d['product']) == STEAM_VIRTUAL_IDS:
                    return node
            if self._clock() >= deadline:
                return None
            self._sleep(STEAM_NODE_POLL_S)

    # ---- ops
    def plug(self, model: str, tag: str) -> dict:
        spec = self._models.get(model)
        if spec is None:
            raise PadError(f'unknown model: {model}')
        with self._lock:
            old = self._pads.pop(tag, None)
        if old is not None:
            self._close(old)
        before = set(self._devices())
        phys = phys_for(tag)
        ui = self._factory(spec, phys)
        # Registered before anything else can fail, so unplug_all (the watchdog's restore) always reaches it.
        pad = _Pad(tag, model, spec, ui, None, None)
        with self._lock:
            self._pads[tag] = pad
        try:
            raw = self._find_raw_node(phys)
        except BaseException:
            with self._lock:
                if self._pads.get(tag) is pad:
                    del self._pads[tag]
            self._close(pad)
            raise
        pad.raw_node = raw
        # Steam makes its virtual pad about 210 ms after the fake one, for the models it takes; for the
        # others there is nothing to wait for.
        steam = self._find_steam_node(before | {raw}) if model in STEAM_MODELS else None
        pad.steam_node = steam
        return {'tag': tag, 'rawNode': raw, 'steamNode': steam}

    def _find_raw_node(self, phys: str) -> str:
        deadline = self._clock() + 1000
        while True:
            for node, d in self._devices().items():
                if d['phys'] == phys:
                    return node
            if self._clock() >= deadline:
                raise PadError(f'the fake pad {phys} never appeared in {self._sysfs}')
            self._sleep(0.01)

    def _pad(self, tag: str) -> _Pad:
        with self._lock:
            pad = self._pads.get(tag)
        if pad is None or pad.closed:
            raise PadError(f'no pad with tag {tag}')
        return pad

    def buttons(self, tag: str) -> dict:
        return {'buttons': models_mod.supported_buttons(self._pad(tag).model)}

    def press(self, tag: str, button: str, holdMs=None, at=None, waitUp=False) -> dict:
        """Presses `button`: key down now (or at `at`), key up after `holdMs`. Returns `{at}`, the key-down time. With `waitUp`
        it also waits for the key-up and adds `upAt`, when the key really went up (the timer can be late on a busy device)."""
        pad = self._pad(tag)
        if button not in BUTTON_NAMES:
            raise PadError(f'unknown button: {button}')
        if button not in models_mod.supported_buttons(pad.model):
            raise PadError(f'the {pad.model_key} pad has no {button} button')
        hold = DEFAULT_HOLD_MS if holdMs is None else self._number(holdMs, 'holdMs')
        if button == 'guide':
            hold = GUIDE_DEFAULT_HOLD_MS if holdMs is None else hold
            if hold > GUIDE_MAX_HOLD_MS:
                raise PadError(f'refusing a {int(hold)} ms guide press: over {GUIDE_MAX_HOLD_MS} ms opens Steam\'s Power dialog')
        if hold < 0 or hold > MAX_HOLD_MS:
            raise PadError(f'holdMs must be between 0 and {MAX_HOLD_MS}')
        target = None
        if at is not None:
            target = self._number(at, 'at')
            if target > self._clock() + MAX_AT_AHEAD_MS:
                raise PadError(f'at is more than {MAX_AT_AHEAD_MS // 1000} s ahead; refusing to hold a request that long')
        control, down, up = self._control(pad.model, button)
        if target is not None:
            sleep_until(target, now=self._clock, sleep=self._sleep)
        token = object()
        released = threading.Event() if waitUp else None
        up_stamp: list[float] = []
        with pad.lock:
            if pad.closed:
                raise PadError(f'no pad with tag {tag}')
            if control in pad.held:
                # Pressed again before it was released: let go first, so the kernel sees a fresh press.
                self._write(pad, control, up)
            pressed_at = self._clock()
            self._write(pad, control, down)
            pad.held[control] = token
        pad.timers.append(self._schedule(hold / 1000.0, lambda: self._release(pad, control, up, token, released, up_stamp)))
        if released is None:
            return {'at': pressed_at}
        if not released.wait(hold / 1000.0 + self._up_wait_s):
            raise PadError(f'the {button} key-up never happened')
        return {'at': pressed_at, 'upAt': up_stamp[0]}

    @staticmethod
    def _number(value, name: str) -> float:
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise PadError(f'{name} must be a finite number')
        return float(value)

    @staticmethod
    def _control(model: Model, button: str):
        """(control key, value written to press it, value written to release it)"""
        if button in DIRECTIONS:
            if model.hat:
                axis = models_mod.ABS_HAT0X if button in ('left', 'right') else models_mod.ABS_HAT0Y
                return (models_mod.EV_ABS, axis), (-1 if button in ('left', 'up') else 1), 0
            return (models_mod.EV_KEY, model.dpad[button]), 1, 0
        return (models_mod.EV_KEY, model.buttons[button]), 1, 0

    @staticmethod
    def _write(pad: _Pad, control, value: int) -> None:
        pad.ui.write(control[0], control[1], value)
        pad.ui.syn()

    def _release(self, pad: _Pad, control, release_value: int, token, released=None, up_stamp=None) -> None:
        try:
            with pad.lock:
                if pad.closed or pad.held.get(control) is not token:
                    return
                del pad.held[control]
                # Stamped before the write, as the key-down is.
                if up_stamp is not None:
                    up_stamp.append(self._clock())
                self._write(pad, control, release_value)
        finally:
            # A release that never wrote (the pad was closed, or a newer press took the key) is over as well.
            if released is not None:
                if up_stamp is not None and not up_stamp:
                    up_stamp.append(self._clock())
                released.set()

    def unplug(self, tag: str) -> dict:
        with self._lock:
            pad = self._pads.pop(tag, None)
        if pad is None:
            raise PadError(f'no pad with tag {tag}')
        at = self._clock()
        self._close(pad)
        return {'at': at}

    def _close(self, pad: _Pad) -> None:
        with pad.lock:
            pad.closed = True
            pad.held.clear()
        for t in pad.timers:
            try:
                t.cancel()
            except Exception:  # noqa: BLE001
                pass
        pad.ui.close()

    def release_all(self, wait_s: float = 1.0) -> None:
        """Closes every fake pad, then waits for sysfs to stop showing any (the kernel drops a uinput pad as soon
        as its fd closes). Raises if one is still there: that is a pad someone else's process holds open."""
        self.unplug_all()
        deadline = self._clock() + wait_s * 1000
        while self.leftovers():
            if self._clock() >= deadline:
                raise RuntimeError(f'fake pads still present: {", ".join(self.leftovers())}')
            self._sleep(0.05)

    def unplug_all(self) -> None:
        """Closes every fake pad this helper made. Every pad is tried; the first failure is raised afterwards."""
        with self._lock:
            pads = list(self._pads.values())
            self._pads.clear()
        first = None
        for pad in pads:
            try:
                self._close(pad)
            except Exception as e:  # noqa: BLE001
                first = first or e
        if first is not None:
            raise first
