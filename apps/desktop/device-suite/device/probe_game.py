"""The suite's probe game: a tiny fullscreen SDL2 program that logs every controller button-down it receives.

Loadkit launches it as a manual game (`python3 -I probe_game.py --log <path>`), so a scenario can tell whether a
press landed in a game after handback. Each button-down is one JSON line, appended and flushed at once:

    {"at": <CLOCK_MONOTONIC ms>, "button": "<sdl name>", "instance": <n>, "name": "<controller name>",
     "vendor": <usb vendor id or null>, "product": <usb product id or null>}

`button` is SDL's own name for it (SDL_GameControllerGetStringForButton: a, b, x, y, back, guide, start,
leftstick, rightstick, leftshoulder, rightshoulder, dpup, dpdown, dpleft, dpright). `instance` is SDL's joystick
instance id; `name`, `vendor` and `product` say what the controller is. Real pads are opened and logged like the
fake ones, so a reader must not assume the first line is the suite's pad. (Launched through Steam, real and fake
pads can all look like Steam's virtual pad, so these fields cannot always tell them apart: the runner also asks the
helper whether a real pad was pressed during a measurement.)

It uses the system SDL2 through ctypes (no pygame, no pip). Event type codes and struct offsets are the ones
measured on the Steam Machine (facts doc, section 5).

Focus is under test, so SDL's background-events hint is NOT set: a probe that logged presses while unfocused would
hide leaks. `--background-events` turns it on for a smoke test of the probe alone.

Exit codes: 0 on SIGTERM (or SIGINT / the window closing), 1 when SDL will not start, 2 when libSDL2 cannot be loaded.
"""
import argparse
import ctypes
import ctypes.util
import json
import os
import signal
import struct
import sys
import time


def mono_ms():
    # Not imported from clock.py: this file is copied on its own and run with `python3 -I`, which has no script directory on sys.path.
    return time.clock_gettime(time.CLOCK_MONOTONIC) * 1000.0


TITLE = 'Loadkit probe game'
POLL_S = 0.002  # well under the 4 ms the suite's timings assume

# SDL_EventType (SDL_events.h)
QUIT = 0x100
CONTROLLER_AXIS = 0x650
CONTROLLER_BUTTON_DOWN = 0x651
CONTROLLER_BUTTON_UP = 0x652
DEVICE_ADDED = 0x653  # `which` is a device index
DEVICE_REMOVED = 0x654  # `which` is a joystick instance id

SDL_INIT_VIDEO = 0x20
SDL_INIT_JOYSTICK = 0x200
SDL_INIT_GAMECONTROLLER = 0x2000
SDL_WINDOWPOS_UNDEFINED = 0x1FFF0000
SDL_WINDOW_FULLSCREEN_DESKTOP = 0x1001
SDL_WINDOW_HIDDEN = 0x8
SDL_EVENT_SIZE = 56

# Controller device/button events start type u32, timestamp u32, which i32 (offset 8), button u8 (12), state u8 (13).
_HEADER = struct.Struct('<IIiBB')

LIBRARY_NAMES = ('libSDL2-2.0.so.0', 'libSDL2-2.0.so', 'libSDL2.so')


class SdlUnavailable(Exception):
    pass


def open_log(path):
    """Appends, line-buffered, so a reader sees every press as soon as it is written."""
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    return open(path, 'a', buffering=1, encoding='utf-8')


class Probe:
    """Turns SDL events into log lines. `sdl` is the thin wrapper below (or a fake); `write` takes one line."""

    def __init__(self, sdl, write, now=mono_ms):
        self.sdl = sdl
        self.write = write
        self.now = now
        self.pads = {}  # joystick instance id -> {'name', 'vendor', 'product'}, for every controller held open
        self.quit = False

    def open_all(self, count):
        for index in range(count):
            self._open(index)

    def _open(self, index):
        opened = self.sdl.open_controller(index)
        if opened is None:
            return
        # A pad seen twice (the startup scan, then SDL's own added event) is the same entry: `open_controller` has
        # already given back the extra SDL reference.
        self.pads[opened['instance']] = {k: opened[k] for k in ('name', 'vendor', 'product')}

    def pump(self):
        """Drains SDL's queue. Each event is stamped as it is polled."""
        while True:
            raw = self.sdl.poll_event()
            if raw is None:
                return
            # Poll time: the moment the event left SDL's queue, not when the press happened. With a poll interval of
            # 2 ms the two differ by at most that plus SDL's own read; the suite's timings allow for it.
            self.handle(raw, self.now())

    def handle(self, raw, at):
        if len(raw) < _HEADER.size:
            return
        etype, _, which, button, _state = _HEADER.unpack_from(raw)
        if etype == CONTROLLER_BUTTON_DOWN:
            name = self.sdl.button_name(button)
            pad = self.pads.get(which) or {}
            self.write(json.dumps({
                'at': at,
                'button': name if name else str(button),
                'instance': which,
                'name': pad.get('name'),
                'vendor': pad.get('vendor'),
                'product': pad.get('product'),
            }))
        elif etype == DEVICE_ADDED:
            self._open(which)
        elif etype == DEVICE_REMOVED:
            if self.pads.pop(which, None) is not None:
                self.sdl.close_controller(which)
        elif etype == QUIT:
            self.quit = True


class _Rect(ctypes.Structure):
    _fields_ = [('x', ctypes.c_int), ('y', ctypes.c_int), ('w', ctypes.c_int), ('h', ctypes.c_int)]


class Sdl:
    """The SDL2 calls the probe needs, over ctypes."""

    @classmethod
    def load(cls):
        tried = []

        def attempt(name):
            try:
                return cls(ctypes.CDLL(name))
            except OSError as e:
                tried.append(f'{name}: {e}')
                return None

        for name in LIBRARY_NAMES:
            sdl = attempt(name)
            if sdl:
                return sdl
        # Only now the loader's own search (it can shell out to ldconfig or gcc).
        found = ctypes.util.find_library('SDL2')
        sdl = attempt(found) if found else None
        if sdl:
            return sdl
        raise SdlUnavailable('cannot load libSDL2 (' + '; '.join(tried) + ')')

    def __init__(self, lib):
        self.lib = lib
        p, i, s = ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p
        for name, restype, argtypes in (
            ('SDL_Init', i, [ctypes.c_uint32]),
            ('SDL_GetError', s, []),
            ('SDL_SetHint', i, [s, s]),
            ('SDL_PollEvent', i, [p]),
            ('SDL_NumJoysticks', i, []),
            ('SDL_IsGameController', i, [i]),
            ('SDL_GameControllerOpen', p, [i]),
            ('SDL_GameControllerClose', None, [p]),
            ('SDL_GameControllerName', s, [p]),
            ('SDL_GameControllerGetJoystick', p, [p]),
            ('SDL_JoystickInstanceID', ctypes.c_int32, [p]),
            ('SDL_GameControllerGetStringForButton', s, [i]),
            ('SDL_CreateWindow', p, [s, i, i, i, i, ctypes.c_uint32]),
            ('SDL_ShowWindow', None, [p]),
            ('SDL_CreateRenderer', p, [p, i, ctypes.c_uint32]),
            ('SDL_GetRendererOutputSize', i, [p, ctypes.POINTER(i), ctypes.POINTER(i)]),
            ('SDL_SetRenderDrawColor', i, [p, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint8, ctypes.c_uint8]),
            ('SDL_RenderClear', i, [p]),
            ('SDL_RenderFillRect', i, [p, ctypes.POINTER(_Rect)]),
            ('SDL_RenderPresent', None, [p]),
            ('SDL_ShowCursor', i, [i]),
            ('SDL_DestroyRenderer', None, [p]),
            ('SDL_DestroyWindow', None, [p]),
            ('SDL_Quit', None, []),
        ):
            fn = getattr(lib, name)
            fn.restype = restype
            fn.argtypes = argtypes
        self._event = (ctypes.c_uint8 * SDL_EVENT_SIZE)()
        self._controllers = {}  # instance id -> SDL_GameController*
        self._window = self._renderer = None

    def error(self):
        message = self.lib.SDL_GetError()
        return message.decode('utf-8', 'replace') if message else 'unknown error'

    def init(self, background_events=False):
        if background_events:
            self.lib.SDL_SetHint(b'SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS', b'1')
        if self.lib.SDL_Init(SDL_INIT_VIDEO | SDL_INIT_JOYSTICK | SDL_INIT_GAMECONTROLLER) != 0:
            raise RuntimeError('SDL_Init failed: ' + self.error())
        # Hidden until the renderer exists: SDL replaces the window to fit the renderer, and a window already on screen
        # would take the focus, give it back to Loadkit for about 70 ms and take it again (Steam Machine, 2027-01-01).
        self._window = self.lib.SDL_CreateWindow(
            TITLE.encode(), SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, 960, 540,
            SDL_WINDOW_FULLSCREEN_DESKTOP | SDL_WINDOW_HIDDEN)
        if not self._window:
            raise RuntimeError('SDL_CreateWindow failed: ' + self.error())
        # No vsync: a present that waits for the display would stretch the poll interval.
        self._renderer = self.lib.SDL_CreateRenderer(self._window, -1, 0)
        if not self._renderer:
            raise RuntimeError('SDL_CreateRenderer failed: ' + self.error())
        self.lib.SDL_ShowCursor(0)
        self.lib.SDL_ShowWindow(self._window)

    def joystick_count(self):
        return self.lib.SDL_NumJoysticks()

    def poll_event(self):
        if self.lib.SDL_PollEvent(ctypes.byref(self._event)) != 1:
            return None
        return bytes(self._event)

    def _usb_id(self, symbol, controller):
        """The pad's USB vendor or product id; None when this SDL is too old to say (before 2.0.6) or it is unknown (0)."""
        fn = getattr(self.lib, symbol, None)
        if fn is None:
            return None
        fn.restype = ctypes.c_uint16
        fn.argtypes = [ctypes.c_void_p]
        return fn(controller) or None

    def open_controller(self, index):
        """{'instance', 'name', 'vendor', 'product'} for the pad at this device index, or None if it is not a game controller."""
        if not self.lib.SDL_IsGameController(index):
            return None
        controller = self.lib.SDL_GameControllerOpen(index)
        if not controller:
            return None
        instance = self.lib.SDL_JoystickInstanceID(self.lib.SDL_GameControllerGetJoystick(controller))
        if instance in self._controllers:
            # SDL refcounts opens of one pad: give back the extra reference so a later close really closes it.
            self.lib.SDL_GameControllerClose(controller)
        else:
            self._controllers[instance] = controller
        name = self.lib.SDL_GameControllerName(controller)
        return {
            'instance': instance,
            'name': name.decode('utf-8', 'replace') if name else '',
            'vendor': self._usb_id('SDL_GameControllerGetVendor', controller),
            'product': self._usb_id('SDL_GameControllerGetProduct', controller),
        }

    def close_controller(self, instance):
        controller = self._controllers.pop(instance, None)
        if controller:
            self.lib.SDL_GameControllerClose(controller)

    def button_name(self, button):
        name = self.lib.SDL_GameControllerGetStringForButton(button)
        return name.decode('ascii', 'replace') if name else None

    def draw(self, frame):
        """One repaint: a bar sweeping across, and the frame count in binary (16 squares, lowest bit left)."""
        r = self._renderer
        w, h = ctypes.c_int(0), ctypes.c_int(0)
        self.lib.SDL_GetRendererOutputSize(r, ctypes.byref(w), ctypes.byref(h))
        width, height = w.value or 960, h.value or 540
        self._fill(r, (16, 16, 32), _Rect(0, 0, width, height))
        self._fill(r, (240, 200, 80), _Rect((frame * 6) % width, height // 2 - 30, 120, 60))
        size = max(8, width // 64)
        for bit in range(16):
            on = (frame >> bit) & 1
            self._fill(r, (240, 240, 240) if on else (60, 60, 80), _Rect(size + bit * (size + 4), size, size, size))
        self.lib.SDL_RenderPresent(r)

    def _fill(self, renderer, color, rect):
        self.lib.SDL_SetRenderDrawColor(renderer, color[0], color[1], color[2], 255)
        self.lib.SDL_RenderFillRect(renderer, ctypes.byref(rect))

    def shutdown(self):
        for instance in list(self._controllers):
            self.close_controller(instance)
        self._controllers.clear()
        if self._renderer:
            self.lib.SDL_DestroyRenderer(self._renderer)
        if self._window:
            self.lib.SDL_DestroyWindow(self._window)
        self._renderer = self._window = None
        self.lib.SDL_Quit()


def parse_args(argv):
    parser = argparse.ArgumentParser(description="Loadkit device suite's probe game")
    parser.add_argument('--log', required=True, help='file the button-down lines are appended to')
    parser.add_argument('--background-events', action='store_true',
                        help='log presses while unfocused (SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS); smoke tests only')
    return parser.parse_args(argv)


def main(argv=None, load_sdl=Sdl.load, stderr=lambda text: print(text, file=sys.stderr)):
    args = parse_args(sys.argv[1:] if argv is None else argv)
    try:
        sdl = load_sdl()
    except SdlUnavailable as e:
        stderr(f'probe_game: {e}')
        return 2
    # x11 under gamescope; a caller's own choice wins. SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS is deliberately not set here.
    os.environ.setdefault('SDL_VIDEODRIVER', 'x11')
    stopping = []
    try:
        sdl.init(background_events=args.background_events)
    except RuntimeError as e:
        stderr(f'probe_game: {e}')
        return 1
    # After SDL_Init, which installs its own SIGTERM handler: ours replaces it, so SIGTERM ends the loop cleanly.
    signal.signal(signal.SIGTERM, lambda *_: stopping.append(True))
    signal.signal(signal.SIGINT, lambda *_: stopping.append(True))
    try:
        log = open_log(args.log)
    except OSError as e:
        sdl.shutdown()
        stderr(f'probe_game: cannot open the log {args.log}: {e}')
        return 1
    with log:
        probe = Probe(sdl, lambda line: (log.write(line + '\n'), log.flush()))
        probe.open_all(sdl.joystick_count())
        frame = 0
        try:
            while not stopping and not probe.quit:
                probe.pump()
                sdl.draw(frame)
                frame += 1
                time.sleep(POLL_S)
        finally:
            sdl.shutdown()
    return 0


if __name__ == '__main__':
    sys.exit(main())
