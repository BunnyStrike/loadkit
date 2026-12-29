//! One mapping table per pad family: which button or axis means what.
//!
//! These matter for pads Steam does not wrap. A wrapped pad is read through Steam's own virtual
//! Xbox pad, which already carries the user's Steam mapping.

use super::codes::*;
use super::intent::NavIntent::{self, *};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Family {
    /// Xbox pads, Steam's virtual pad, and pads that copy their layout (8BitDo).
    Xbox,
    PlayStation,
    Nintendo,
    /// Joystick-style HID pads with numbered buttons and no agreed layout.
    Generic,
}

/// What an axis does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Axis {
    /// -1, 0 or 1.
    Hat(NavIntent, NavIntent),
    /// Rests in the middle.
    Stick(NavIntent, NavIntent),
    /// Rests at its minimum.
    Trigger(NavIntent),
}

const DPAD_KEYS: [(u16, NavIntent); 4] = [
    (BTN_DPAD_UP, Up),
    (BTN_DPAD_DOWN, Down),
    (BTN_DPAD_LEFT, Left),
    (BTN_DPAD_RIGHT, Right),
];

const XBOX: &[(u16, NavIntent)] = &[
    (BTN_SOUTH, Confirm),
    (BTN_EAST, Back),
    (BTN_NORTH, AltAction),
    (BTN_WEST, Search),
    (BTN_TL, TabPrev),
    (BTN_TR, TabNext),
    (BTN_START, Menu),
];

/// Square is WEST and triangle is NORTH here, the other way round from xpad's X and Y.
const PLAYSTATION: &[(u16, NavIntent)] = &[
    (BTN_SOUTH, Confirm),
    (BTN_EAST, Back),
    (BTN_WEST, AltAction),
    (BTN_NORTH, Search),
    (BTN_TL, TabPrev),
    (BTN_TR, TabNext),
    (BTN_START, Menu),
];

/// By label, as Steam maps it: A is the right-hand button. ZL and ZR are plain buttons.
const NINTENDO: &[(u16, NavIntent)] = &[
    (BTN_EAST, Confirm),
    (BTN_SOUTH, Back),
    (BTN_NORTH, AltAction),
    (BTN_WEST, Search),
    (BTN_TL, TabPrev),
    (BTN_TR, TabNext),
    (BTN_TL2, PageUp),
    (BTN_TR2, PageDown),
    (BTN_START, Menu),
];

/// Buttons are only numbered. Start is the 8th on the pads we know of (LOAD-161) and the 10th on
/// pads that number their triggers first, so both open Settings.
const GENERIC: &[(u16, NavIntent)] = &[
    (BTN_TRIGGER, Confirm),
    (BTN_TRIGGER + 1, Back),
    (BTN_TRIGGER + 2, AltAction),
    (BTN_TRIGGER + 3, Search),
    (BTN_TRIGGER + 4, TabPrev),
    (BTN_TRIGGER + 5, TabNext),
    (BTN_TRIGGER + 7, Menu),
    (BTN_TRIGGER + 9, Menu),
];

impl Family {
    /// `numbered` is true for a pad whose buttons start at BTN_TRIGGER instead of BTN_SOUTH.
    pub fn of(vendor: Option<&str>, numbered: bool) -> Family {
        if numbered {
            return Family::Generic;
        }
        match vendor {
            Some("054c") => Family::PlayStation,
            Some("057e") => Family::Nintendo,
            _ => Family::Xbox,
        }
    }

    pub fn button(self, code: u16) -> Option<NavIntent> {
        let table = match self {
            Family::Xbox => XBOX,
            Family::PlayStation => PLAYSTATION,
            Family::Nintendo => NINTENDO,
            Family::Generic => GENERIC,
        };
        table
            .iter()
            .chain(&DPAD_KEYS)
            .find(|(c, _)| *c == code)
            .map(|(_, intent)| *intent)
    }

    pub fn axis(self, code: u16) -> Option<Axis> {
        Some(match (code, self) {
            (ABS_HAT0X, _) => Axis::Hat(Left, Right),
            (ABS_HAT0Y, _) => Axis::Hat(Up, Down),
            (ABS_X, _) => Axis::Stick(Left, Right),
            (ABS_Y, _) => Axis::Stick(Up, Down),
            // Joystick-style pads put the right stick on Z and RZ. Read as triggers, a stick at rest
            // would sit half-pressed.
            (ABS_Z, Family::Generic) => Axis::Stick(ScrollLeft, ScrollRight),
            (ABS_RZ, Family::Generic) => Axis::Stick(ScrollUp, ScrollDown),
            (ABS_Z, _) => Axis::Trigger(PageUp),
            (ABS_RZ, _) => Axis::Trigger(PageDown),
            (ABS_RX, _) => Axis::Stick(ScrollLeft, ScrollRight),
            (ABS_RY, _) => Axis::Stick(ScrollUp, ScrollDown),
            _ => return None,
        })
    }

    /// The range to assume when the kernel would not say.
    pub fn default_range(self, axis: Axis) -> (i32, i32) {
        match (axis, self) {
            (Axis::Hat(..), _) => (-1, 1),
            (Axis::Trigger(_), _) | (_, Family::PlayStation | Family::Generic) => (0, 255),
            (Axis::Stick(..), _) => (-32768, 32767),
        }
    }
}
