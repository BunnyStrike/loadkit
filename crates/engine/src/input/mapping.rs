//! One mapping table per pad family: which button or axis means what.
//!
//! These matter for pads Steam does not wrap. A wrapped pad is read through Steam's own virtual
//! Xbox pad, which already carries the user's Steam mapping.

use serde::{Deserialize, Serialize};

use super::codes::*;
use super::discovery::Ranges;
use super::intent::NavIntent::{self, *};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Family {
    /// Xbox pads, Steam's virtual pad, and pads that copy their layout (8BitDo).
    #[default]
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

/// Buttons are only numbered. Start is the 8th on some pads (LOAD-161) and the 10th on others, so both
/// open Settings. On the second kind the 8th is the right trigger, which opens Settings too.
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
    /// `has_button` says whether the pad has a button code.
    pub fn of(
        vendor: Option<&str>,
        product: Option<&str>,
        has_button: impl Fn(u16) -> bool,
    ) -> Family {
        if has_button(BTN_TRIGGER) && !has_button(BTN_SOUTH) {
            return Family::Generic;
        }
        match vendor {
            Some("054c") => Family::PlayStation,
            // The N64 and NES pads for Switch Online report A as SOUTH, like an Xbox pad. The NES ones
            // share an id with a Joy-Con, which has a top button.
            Some("057e") if product == Some("2019") => Family::Xbox,
            Some("057e") if has_button(BTN_SOUTH) && !has_button(BTN_NORTH) => Family::Xbox,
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

    /// Whether the right stick is on Z and RZ, where most pads have their triggers. True for Xbox
    /// pads over Bluetooth, Stadia pads and most generic ones. Read as triggers, a stick at rest
    /// would sit half-pressed and scroll by itself.
    pub fn right_stick_on_z(self, ranges: &Ranges) -> bool {
        let has = |code: u16| ranges.contains_key(&code);
        self == Family::Generic
            || has(ABS_GAS)
            || has(ABS_BRAKE)
            || (has(ABS_Z) && has(ABS_RZ) && !has(ABS_RX) && !has(ABS_RY))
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

pub fn axis(code: u16, right_stick_on_z: bool) -> Option<Axis> {
    Some(match (code, right_stick_on_z) {
        (ABS_HAT0X, _) => Axis::Hat(Left, Right),
        (ABS_HAT0Y, _) => Axis::Hat(Up, Down),
        (ABS_X, _) => Axis::Stick(Left, Right),
        (ABS_Y, _) => Axis::Stick(Up, Down),
        (ABS_RX, false) | (ABS_Z, true) => Axis::Stick(ScrollLeft, ScrollRight),
        (ABS_RY, false) | (ABS_RZ, true) => Axis::Stick(ScrollUp, ScrollDown),
        (ABS_Z, false) | (ABS_BRAKE, _) => Axis::Trigger(PageUp),
        (ABS_RZ, false) | (ABS_GAS, _) => Axis::Trigger(PageDown),
        _ => return None,
    })
}
