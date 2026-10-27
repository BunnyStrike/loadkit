// Linux evdev event-type and code constants, from `linux/input-event-codes.h` (kernel headers,
// e.g. include/uapi/linux/input-event-codes.h — NOT taken from memory of "what the button
// numbers probably are"). Defined as named, exported constants specifically so a wrong mapping
// is discoverable: intent-state.ts logs any code that doesn't appear here (behind a debug flag)
// instead of silently dropping it, and this mapping must still be verified against a real
// device (see the AXIS_MAX note in intent-state.ts) before it's trusted on hardware.

// --- Event types (struct input_event.type) ---
export const EV_SYN = 0x00;
export const EV_KEY = 0x01;
export const EV_ABS = 0x03;

// --- EV_SYN codes ---
/** The kernel's event buffer overflowed and the queued events were discarded (possibly a release). */
export const SYN_DROPPED = 3;

// --- Button codes (struct input_event.code when type === EV_KEY) ---
// BTN_GAMEPAD block starts at 0x130 (BTN_A). Steam Input's emulated "Microsoft X-Box 360 pad"
// devices report through this block, matching a real xpad-driven Xbox 360 controller.
export const BTN_A = 0x130;
export const BTN_B = 0x131;
export const BTN_X = 0x133;
export const BTN_Y = 0x134;
export const BTN_TL = 0x136;
export const BTN_TR = 0x137;
export const BTN_SELECT = 0x13a;
export const BTN_START = 0x13b;
export const BTN_MODE = 0x13c;
export const BTN_THUMBL = 0x13d;
export const BTN_THUMBR = 0x13e;

// --- Absolute axis codes (struct input_event.code when type === EV_ABS) ---
export const ABS_X = 0x00; // left stick, horizontal
export const ABS_Y = 0x01; // left stick, vertical
export const ABS_Z = 0x02; // left trigger, 0..255 on xpad-style devices
export const ABS_RX = 0x03; // right stick, horizontal
export const ABS_RY = 0x04; // right stick, vertical
export const ABS_RZ = 0x05; // right trigger, 0..255 on xpad-style devices
export const ABS_HAT0X = 0x10; // d-pad, horizontal (-1/0/1)
export const ABS_HAT0Y = 0x11; // d-pad, vertical (-1/0/1)
