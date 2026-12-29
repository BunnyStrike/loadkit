//! Event types and codes from the kernel's `include/uapi/linux/input-event-codes.h`.

pub const EV_SYN: u16 = 0x00;
pub const EV_KEY: u16 = 0x01;
pub const EV_ABS: u16 = 0x03;

/// The end of one input frame: everything that changed at the same moment has been sent.
pub const SYN_REPORT: u16 = 0;
/// The kernel's buffer overflowed and events were lost, possibly a release.
pub const SYN_DROPPED: u16 = 3;

/// First button of a device that calls itself a joystick.
pub const BTN_TRIGGER: u16 = 0x120;
pub const BTN_SOUTH: u16 = 0x130;
pub const BTN_EAST: u16 = 0x131;
/// The kernel also calls this BTN_X. xpad reports the button labelled X here (left), while Sony and
/// Nintendo drivers report the top button.
pub const BTN_NORTH: u16 = 0x133;
/// The kernel also calls this BTN_Y. See [`BTN_NORTH`].
pub const BTN_WEST: u16 = 0x134;
pub const BTN_TL: u16 = 0x136;
pub const BTN_TR: u16 = 0x137;
pub const BTN_TL2: u16 = 0x138;
pub const BTN_TR2: u16 = 0x139;
pub const BTN_START: u16 = 0x13b;
pub const BTN_DPAD_UP: u16 = 0x220;
pub const BTN_DPAD_DOWN: u16 = 0x221;
pub const BTN_DPAD_LEFT: u16 = 0x222;
pub const BTN_DPAD_RIGHT: u16 = 0x223;

pub const ABS_X: u16 = 0x00;
pub const ABS_Y: u16 = 0x01;
pub const ABS_Z: u16 = 0x02;
pub const ABS_RX: u16 = 0x03;
pub const ABS_RY: u16 = 0x04;
pub const ABS_RZ: u16 = 0x05;
/// Right and left trigger on pads that put the right stick on Z and RZ.
pub const ABS_GAS: u16 = 0x09;
pub const ABS_BRAKE: u16 = 0x0a;
pub const ABS_HAT0X: u16 = 0x10;
pub const ABS_HAT0Y: u16 = 0x11;
