"""The fake pads' shapes, from the Task 1 facts file section 2 (measured against Steam Input on the device).

No evdev import here: the key and axis codes are the numbers from linux/input-event-codes.h, so this loads on
the Mac. `buttons` maps the runner's button names to key codes; directions are separate (`hat`, or `dpad`
keys for a model whose d-pad is buttons)."""
from dataclasses import dataclass, field, replace

EV_KEY = 1
EV_ABS = 3

BTN_TRIGGER = 0x120
BTN_SOUTH = 0x130
BTN_EAST = 0x131
BTN_NORTH = 0x133
BTN_WEST = 0x134
BTN_Z = 0x135
BTN_TL = 0x136
BTN_TR = 0x137
BTN_TL2 = 0x138
BTN_TR2 = 0x139
BTN_SELECT = 0x13A
BTN_START = 0x13B
BTN_MODE = 0x13C
BTN_THUMBL = 0x13D
BTN_THUMBR = 0x13E
BTN_DPAD_UP = 0x220
BTN_DPAD_DOWN = 0x221
BTN_DPAD_LEFT = 0x222
BTN_DPAD_RIGHT = 0x223

ABS_X = 0x00
ABS_Y = 0x01
ABS_Z = 0x02
ABS_RX = 0x03
ABS_RY = 0x04
ABS_RZ = 0x05
ABS_HAT0X = 0x10
ABS_HAT0Y = 0x11

# The names the runner's scenarios press, in the order `pad.buttons` lists them.
BUTTON_NAMES = ('a', 'b', 'x', 'y', 'lb', 'rb', 'back', 'start', 'guide', 'up', 'down', 'left', 'right')
DIRECTIONS = ('up', 'down', 'left', 'right')

# (value, min, max, fuzz, flat, resolution): python-evdev's AbsInfo field order.
AbsSpec = tuple[int, int, int, int, int, int]


@dataclass(frozen=True)
class Model:
    vendor: int
    product: int
    name: str
    #: runner button name -> key code (never directions)
    buttons: dict[str, int]
    #: ((axis code, AbsSpec), ...)
    axes: tuple[tuple[int, AbsSpec], ...]
    #: the d-pad is the HAT0 axes
    hat: bool = True
    #: runner direction name -> key code, for a model whose d-pad is buttons
    dpad: dict[str, int] = field(default_factory=dict)
    #: keys the pad has that no runner name maps to (stick clicks, BTN_Z, triggers, the DPAD buttons)
    extra_keys: tuple[int, ...] = ()


_STICK: AbsSpec = (0, -32768, 32767, 16, 128, 0)
_HAT: AbsSpec = (0, -1, 1, 0, 0, 0)


def _trigger(top: int) -> AbsSpec:
    return (0, 0, top, 0, 0, 0)


_XBOX_BUTTONS = {
    'a': BTN_SOUTH, 'b': BTN_EAST, 'x': BTN_NORTH, 'y': BTN_WEST,
    'lb': BTN_TL, 'rb': BTN_TR, 'back': BTN_SELECT, 'start': BTN_START, 'guide': BTN_MODE,
}
_STICK_CLICKS = (BTN_THUMBL, BTN_THUMBR)


def _xbox(vendor: int, product: int, name: str, trigger_top: int = 255) -> Model:
    return Model(
        vendor, product, name, dict(_XBOX_BUTTONS),
        axes=(
            (ABS_X, _STICK), (ABS_Y, _STICK), (ABS_RX, _STICK), (ABS_RY, _STICK),
            (ABS_Z, _trigger(trigger_top)), (ABS_RZ, _trigger(trigger_top)),
            (ABS_HAT0X, _HAT), (ABS_HAT0Y, _HAT),
        ),
        extra_keys=_STICK_CLICKS,
    )


_SONY_AXIS: AbsSpec = (128, 0, 255, 0, 0, 0)


def _sony(vendor: int, product: int, name: str) -> Model:
    return Model(
        vendor, product, name, dict(_XBOX_BUTTONS),
        axes=tuple((code, _SONY_AXIS) for code in (ABS_X, ABS_Y, ABS_Z, ABS_RX, ABS_RY, ABS_RZ)) + ((ABS_HAT0X, _HAT), (ABS_HAT0Y, _HAT)),
        extra_keys=(BTN_TL2, BTN_TR2) + _STICK_CLICKS,
    )


_DS4_FACE = {'a': BTN_EAST, 'b': BTN_NORTH, 'x': BTN_SOUTH, 'y': BTN_WEST}

_SWITCH_STICK: AbsSpec = (0, -32767, 32767, 250, 500, 0)

MODELS: dict[str, Model] = {
    'xbox360': _xbox(0x045E, 0x028E, 'Microsoft X-Box 360 pad'),
    'xboxone': _xbox(0x045E, 0x0B12, 'Microsoft Xbox Controller', trigger_top=1023),
    # Steam reads a uinput "ds4" through SDL's PS4 mapping over the sorted key codes (0x130 square, 0x131 cross, 0x133 circle,
    # 0x134 triangle), not the Xbox names: on the device the Xbox-named codes came out rotated (a as X, b as A, x as B).
    'ds4': replace(_sony(0x054C, 0x09CC, 'Sony Interactive Entertainment Wireless Controller'), buttons={**_XBOX_BUTTONS, **_DS4_FACE}),
    'dualsense': replace(_sony(0x054C, 0x0CE6, 'Sony Interactive Entertainment DualSense Wireless Controller'), buttons={**_XBOX_BUTTONS, **_DS4_FACE}),
    # hid-nintendo's shape (d-pad as BTN_DPAD_* keys, no hat) is wrapped by Steam but its d-pad does nothing there:
    # Steam only reacts with a hat. So this one has both, and the presses use the hat.
    'switchpro': Model(
        0x057E, 0x2009, 'Nintendo Co., Ltd. Pro Controller', {**_XBOX_BUTTONS, 'a': BTN_EAST, 'b': BTN_SOUTH},
        axes=(
            (ABS_X, _SWITCH_STICK), (ABS_Y, _SWITCH_STICK), (ABS_RX, _SWITCH_STICK), (ABS_RY, _SWITCH_STICK),
            (ABS_HAT0X, _HAT), (ABS_HAT0Y, _HAT),
        ),
        extra_keys=(BTN_TL2, BTN_TR2, BTN_Z, BTN_DPAD_UP, BTN_DPAD_DOWN, BTN_DPAD_LEFT, BTN_DPAD_RIGHT) + _STICK_CLICKS,
    ),
    '8bitdo': _xbox(0x2DC8, 0x310A, '8BitDo Ultimate 2C Wireless Controller'),
    # BTN_TRIGGER..BTN_BASE4 (10 buttons), no guide; the last two have no runner name.
    'generic': Model(
        0x1234, 0x5678, 'Generic USB Gamepad',
        {'a': BTN_TRIGGER, 'b': BTN_TRIGGER + 1, 'x': BTN_TRIGGER + 2, 'y': BTN_TRIGGER + 3,
         'lb': BTN_TRIGGER + 4, 'rb': BTN_TRIGGER + 5, 'back': BTN_TRIGGER + 6, 'start': BTN_TRIGGER + 7},
        axes=(
            (ABS_X, (128, 0, 255, 0, 0, 0)), (ABS_Y, (128, 0, 255, 0, 0, 0)),
            (ABS_Z, (128, 0, 255, 0, 0, 0)), (ABS_RZ, (128, 0, 255, 0, 0, 0)),
            (ABS_HAT0X, _HAT), (ABS_HAT0Y, _HAT),
        ),
        extra_keys=(BTN_TRIGGER + 8, BTN_TRIGGER + 9),
    ),
}

#: The models Steam wraps in its own virtual pad (Task 1 facts): the others are Loadkit-only.
# Steam took the DualSense too when checked on 2026-11-06; it ignored a fake one on 2026-10-28.
STEAM_MODELS = ['xbox360', 'xboxone', 'ds4', 'dualsense', 'switchpro', '8bitdo']


def supported_buttons(model: Model) -> list[str]:
    """The runner's names this model can press, in the runner's order."""
    has_directions = model.hat or bool(model.dpad)
    return [b for b in BUTTON_NAMES if (b in model.buttons) or (b in DIRECTIONS and has_directions)]


def key_codes(model: Model) -> list[int]:
    """Every key the uinput device declares."""
    return sorted({*model.buttons.values(), *model.extra_keys, *model.dpad.values()})
