//! Raw evdev events in, navigation intents out. No I/O and no clock of its own: every call is given
//! the time, so a recorded session replays exactly.

use std::collections::{BTreeMap, BTreeSet};

use super::codes::*;
use super::discovery::{Pad, Ranges};
use super::intent::{NavIntent, Repeater};
use super::mapping::{axis, Axis, Family};

/// How far a stick or trigger must travel to count as pressed.
const ENGAGE: f64 = 0.5;
/// And how far back to count as released. Every input frame is acted on, so without the gap a stick
/// resting on the threshold would press and release many times a second.
const RELEASE: f64 = 0.4;
/// Until a pad has sent a button or d-pad event, a stick must travel this far. Steam's virtual pad
/// sends a burst of stick noise in the first second after a launch, mostly under 0.1 and at times
/// about 0.55. A real first push goes nearly all the way, so it still works.
const FIRST_ENGAGE: f64 = 0.8;
/// A pad that goes silent this long with something held is treated as having let go. Seen on the
/// Steam Machine: a d-pad press arrives, the pad goes quiet, the release never comes and the press
/// repeats for good. evdev is silent during a real hold too, so this must stay longer than anyone
/// holds a direction in a menu.
pub const STALE_HOLD: u64 = 5000;

/// One raw event: `(type, code, value)` of a `struct input_event`.
pub type Raw = (u16, u16, i32);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fired {
    pub intent: NavIntent,
    pub repeat: bool,
    /// The pads holding it, sorted. One press seen on two nodes is still one intent.
    pub sources: Vec<String>,
}

#[derive(Debug, Default)]
pub struct Core {
    pads: BTreeMap<String, PadState>,
    repeater: Repeater,
    pub stale_releases: u64,
}

impl Core {
    pub fn add(&mut self, pad: &Pad, ranges: Ranges) {
        self.pads
            .insert(pad.path.clone(), PadState::new(pad.family, ranges));
    }

    /// Whatever the pad held is let go. Call [`Core::tick`] afterwards.
    pub fn remove(&mut self, path: &str) {
        self.pads.remove(path);
    }

    /// Returns the intents that fire. Only the end of an input frame can fire any. `unknown` is told
    /// about codes no table knows.
    pub fn event(
        &mut self,
        path: &str,
        raw: Raw,
        now: u64,
        unknown: &mut dyn FnMut(Raw),
    ) -> Vec<Fired> {
        let Some(pad) = self.pads.get_mut(path) else {
            return Vec::new();
        };
        pad.last_event = now;
        if !pad.apply(raw) {
            unknown(raw);
        }
        if (raw.0, raw.1) == (EV_SYN, SYN_REPORT) {
            self.settle(now)
        } else {
            Vec::new()
        }
    }

    /// Fires due repeats and lets go of stale holds. Call it when [`Core::next_deadline`] passes.
    pub fn tick(&mut self, now: u64) -> Vec<Fired> {
        for pad in self.pads.values_mut() {
            if !pad.held.is_empty() && now >= pad.last_event + STALE_HOLD {
                pad.held.clear();
                self.stale_releases += 1;
            }
        }
        self.settle(now)
    }

    /// When [`Core::tick`] next has something to do. `None` while nothing is held.
    pub fn next_deadline(&self) -> Option<u64> {
        let stale = self
            .pads
            .values()
            .filter(|pad| !pad.held.is_empty())
            .map(|pad| pad.last_event + STALE_HOLD);
        stale.chain(self.repeater.next_due()).min()
    }

    fn settle(&mut self, now: u64) -> Vec<Fired> {
        let held: BTreeSet<NavIntent> = self
            .pads
            .values()
            .flat_map(|pad| pad.held.values().copied())
            .collect();
        self.repeater
            .update(&held, now)
            .into_iter()
            .map(|(intent, repeat)| Fired {
                intent,
                repeat,
                sources: self
                    .pads
                    .iter()
                    .filter(|(_, pad)| pad.held.values().any(|held| *held == intent))
                    .map(|(path, _)| path.clone())
                    .collect(),
            })
            .collect()
    }
}

#[derive(Debug)]
struct PadState {
    family: Family,
    right_stick_on_z: bool,
    ranges: Ranges,
    /// What each button or axis holds, by event type and code, so two controls with the same meaning
    /// don't release each other.
    held: BTreeMap<(u16, u16), NavIntent>,
    /// It has sent a button or d-pad event, so its stick can be trusted at [`ENGAGE`].
    proven: bool,
    /// Events were lost: skip the rest of this frame, which may be missing its start.
    skipping: bool,
    last_event: u64,
}

impl PadState {
    fn new(family: Family, ranges: Ranges) -> PadState {
        PadState {
            family,
            right_stick_on_z: family.right_stick_on_z(&ranges),
            ranges,
            held: BTreeMap::new(),
            proven: false,
            skipping: false,
            last_event: 0,
        }
    }

    /// False for a button or axis no table knows.
    fn apply(&mut self, (kind, code, value): Raw) -> bool {
        if kind == EV_SYN {
            match code {
                SYN_DROPPED => {
                    self.held.clear();
                    self.skipping = true;
                }
                SYN_REPORT => self.skipping = false,
                _ => {}
            }
            return true;
        }
        if self.skipping {
            return true;
        }
        let intent = match kind {
            EV_KEY => {
                let Some(intent) = self.family.button(code) else {
                    return false;
                };
                self.proven = true;
                // 1 is a press and 2 the kernel's autorepeat; our own timing paces repeats.
                (value != 0).then_some(intent)
            }
            EV_ABS => {
                let Some(axis) = axis(code, self.right_stick_on_z) else {
                    return false;
                };
                self.axis_intent(code, axis, value)
            }
            _ => return true,
        };
        match intent {
            Some(intent) => self.held.insert((kind, code), intent),
            None => self.held.remove(&(kind, code)),
        };
        true
    }

    fn axis_intent(&mut self, code: u16, axis: Axis, value: i32) -> Option<NavIntent> {
        let (min, max) = self
            .ranges
            .get(&code)
            .copied()
            .unwrap_or_else(|| self.family.default_range(axis));
        let (min, span) = (f64::from(min), (f64::from(max) - f64::from(min)).max(1.0));
        let travel = (f64::from(value) - min) / span;
        let was = self.held.get(&(EV_ABS, code)).copied();
        let reaches = |intent: NavIntent, engage: f64, position: f64| {
            position >= if was == Some(intent) { RELEASE } else { engage }
        };
        match axis {
            // Wider than -1 to 1 it is a touchpad (a Steam Deck's left one), so it reads as a stick.
            Axis::Hat(negative, positive) if max <= 1 => {
                self.proven = true;
                match value.signum() {
                    -1 => Some(negative),
                    1 => Some(positive),
                    _ => None,
                }
            }
            Axis::Trigger(intent) => reaches(intent, ENGAGE, travel).then_some(intent),
            Axis::Hat(negative, positive) | Axis::Stick(negative, positive) => {
                let position = travel * 2.0 - 1.0;
                let engage = if self.proven { ENGAGE } else { FIRST_ENGAGE };
                if reaches(negative, engage, -position) {
                    Some(negative)
                } else {
                    reaches(positive, engage, position).then_some(positive)
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::NavIntent::*;
    use super::*;

    const PATH: &str = "/dev/input/event5";

    fn core(family: Family) -> Core {
        let mut core = Core::default();
        add(&mut core, PATH, family);
        core
    }

    fn add(core: &mut Core, path: &str, family: Family) {
        let pad = Pad {
            path: path.into(),
            name: "pad".into(),
            vendor: None,
            product: None,
            family,
        };
        core.add(&pad, Ranges::new());
    }

    /// Sends the events as one frame and returns what fired.
    fn frame(core: &mut Core, path: &str, events: &[Raw], now: u64) -> Vec<NavIntent> {
        let mut fired = Vec::new();
        for &raw in events.iter().chain(&[(EV_SYN, SYN_REPORT, 0)]) {
            fired.extend(
                core.event(path, raw, now, &mut |_| {})
                    .into_iter()
                    .map(|f| f.intent),
            );
        }
        fired
    }

    fn press(core: &mut Core, code: u16) -> Vec<NavIntent> {
        let fired = frame(core, PATH, &[(EV_KEY, code, 1)], 0);
        frame(core, PATH, &[(EV_KEY, code, 0)], 0);
        fired
    }

    fn axis(core: &mut Core, code: u16, value: i32) -> Vec<NavIntent> {
        frame(core, PATH, &[(EV_ABS, code, value)], 0)
    }

    #[test]
    fn each_family_maps_its_own_buttons() {
        let table = [
            (
                Family::Xbox,
                [BTN_SOUTH, BTN_EAST, BTN_NORTH, BTN_WEST, BTN_START],
            ),
            (
                Family::PlayStation,
                [BTN_SOUTH, BTN_EAST, BTN_WEST, BTN_NORTH, BTN_START],
            ),
            (
                Family::Nintendo,
                [BTN_EAST, BTN_SOUTH, BTN_NORTH, BTN_WEST, BTN_START],
            ),
            (Family::Generic, [0x120, 0x121, 0x122, 0x123, 0x127]),
        ];
        for (family, codes) in table {
            let mut core = core(family);
            let fired: Vec<_> = codes
                .iter()
                .flat_map(|&code| press(&mut core, code))
                .collect();
            assert_eq!(
                fired,
                [Confirm, Back, AltAction, Search, Menu],
                "{family:?}"
            );
        }
    }

    #[test]
    fn a_tap_inside_one_read_is_not_lost() {
        let mut core = core(Family::Xbox);
        assert_eq!(press(&mut core, BTN_SOUTH), [Confirm]);
        assert_eq!(press(&mut core, BTN_SOUTH), [Confirm]);
    }

    #[test]
    fn a_held_direction_waits_then_repeats_and_a_button_never_does() {
        let mut core = core(Family::Xbox);
        assert_eq!(
            frame(
                &mut core,
                PATH,
                &[(EV_ABS, ABS_HAT0Y, 1), (EV_KEY, BTN_SOUTH, 1)],
                0
            ),
            [Down, Confirm]
        );
        assert_eq!(core.next_deadline(), Some(400));
        assert!(core.tick(399).is_empty());
        assert_eq!(core.tick(400).len(), 1);
        assert_eq!(core.next_deadline(), Some(520));
        assert!(core.tick(519).is_empty());
        assert_eq!(core.tick(520)[0].intent, Down);
        frame(
            &mut core,
            PATH,
            &[(EV_ABS, ABS_HAT0Y, 0), (EV_KEY, BTN_SOUTH, 0)],
            530,
        );
        assert_eq!(core.next_deadline(), None);
    }

    #[test]
    fn a_hold_with_no_release_ends_and_is_counted_once() {
        let mut core = core(Family::Xbox);
        frame(&mut core, PATH, &[(EV_ABS, ABS_HAT0Y, 1)], 0);
        let mut last = 0;
        while let Some(at) = core.next_deadline() {
            if !core.tick(at).is_empty() {
                last = at;
            }
        }
        assert!(
            (STALE_HOLD - 120..STALE_HOLD).contains(&last),
            "last repeat at {last}"
        );
        assert_eq!(core.stale_releases, 1);
        // The pad is still usable.
        assert_eq!(
            frame(&mut core, PATH, &[(EV_ABS, ABS_HAT0Y, -1)], 6000),
            [Up]
        );
    }

    #[test]
    fn launch_noise_on_the_stick_is_ignored_but_a_real_first_push_is_not() {
        let mut core = core(Family::Xbox);
        for value in [900, -3200, 18_000, 200] {
            assert_eq!(axis(&mut core, ABS_Y, value), []);
        }
        assert_eq!(axis(&mut core, ABS_Y, 31_000), [Down]);
        axis(&mut core, ABS_Y, 0);
        press(&mut core, BTN_EAST);
        assert_eq!(axis(&mut core, ABS_Y, 18_000), [Down]);
    }

    #[test]
    fn a_stick_on_the_threshold_presses_once() {
        let mut core = core(Family::Xbox);
        press(&mut core, BTN_EAST);
        assert_eq!(axis(&mut core, ABS_X, 16_600), [Right]);
        for value in [16_000, 16_600, 15_000, 16_600] {
            assert_eq!(axis(&mut core, ABS_X, value), []);
        }
        axis(&mut core, ABS_X, 12_000);
        assert_eq!(axis(&mut core, ABS_X, 16_600), [Right]);
    }

    #[test]
    fn axes_use_the_range_the_kernel_reported() {
        // An Xbox One trigger runs to 1023: a quarter pull is not a press.
        let mut core = Core::default();
        let pad = Pad {
            path: PATH.into(),
            name: "pad".into(),
            vendor: Some("045e".into()),
            product: None,
            family: Family::Xbox,
        };
        core.add(&pad, [(ABS_Z, (0, 1023))].into());
        assert_eq!(axis(&mut core, ABS_Z, 255), []);
        assert_eq!(axis(&mut core, ABS_Z, 600), [PageUp]);
    }

    #[test]
    fn eight_bit_sticks_rest_in_the_middle() {
        for family in [Family::PlayStation, Family::Generic] {
            let mut core = core(family);
            assert_eq!(axis(&mut core, ABS_X, 128), []);
            assert_eq!(axis(&mut core, ABS_X, 0), [Left]);
        }
        // A generic pad's right stick is on Z and RZ, resting at half.
        assert_eq!(axis(&mut core(Family::Generic), ABS_Z, 128), []);
    }

    #[test]
    fn lost_events_let_go_of_everything_and_skip_the_broken_frame() {
        let mut core = core(Family::Xbox);
        frame(&mut core, PATH, &[(EV_ABS, ABS_HAT0Y, 1)], 0);
        let lost = [(EV_SYN, SYN_DROPPED, 0), (EV_KEY, BTN_SOUTH, 1)];
        assert_eq!(frame(&mut core, PATH, &lost, 10), []);
        assert_eq!(core.next_deadline(), None);
        assert_eq!(frame(&mut core, PATH, &[(EV_KEY, BTN_EAST, 1)], 20), [Back]);
    }

    #[test]
    fn one_press_on_two_nodes_is_one_intent_from_both() {
        let mut core = core(Family::Xbox);
        add(&mut core, "/dev/input/event4", Family::Xbox);
        for path in [PATH, "/dev/input/event4"] {
            core.event(path, (EV_ABS, ABS_HAT0X, 1), 0, &mut |_| {});
        }
        let fired = core.tick(0);
        assert_eq!(
            fired,
            [Fired {
                intent: Right,
                repeat: false,
                sources: vec!["/dev/input/event4".into(), PATH.into()]
            }]
        );
        // It repeats until both let go.
        core.remove(PATH);
        assert_eq!(core.tick(400).len(), 1);
        core.remove("/dev/input/event4");
        assert!(core.tick(520).is_empty());
    }

    #[test]
    fn reports_unknown_codes() {
        let mut core = core(Family::Xbox);
        let mut seen = Vec::new();
        core.event(PATH, (EV_KEY, 0x2c0, 1), 0, &mut |raw| seen.push(raw));
        assert_eq!(seen, [(EV_KEY, 0x2c0, 1)]);
    }

    #[test]
    fn a_right_stick_on_z_is_not_a_trigger() {
        // An Xbox pad over Bluetooth: the right stick on Z and RZ, the triggers on GAS and BRAKE.
        let stick = (0, 65535);
        let ranges = [
            (ABS_X, stick),
            (ABS_Y, stick),
            (ABS_Z, stick),
            (ABS_RZ, stick),
        ];
        for triggers in [vec![], vec![(ABS_GAS, (0, 1023)), (ABS_BRAKE, (0, 1023))]] {
            let mut core = Core::default();
            let pad = Pad {
                path: PATH.into(),
                name: "pad".into(),
                vendor: None,
                product: None,
                family: Family::Xbox,
            };
            core.add(&pad, ranges.into_iter().chain(triggers).collect());
            assert_eq!(axis(&mut core, ABS_RZ, 40_000), []);
            assert_eq!(axis(&mut core, ABS_RZ, 32_768), []);
            assert_eq!(core.next_deadline(), None);
            assert_eq!(axis(&mut core, ABS_RZ, 65_535), [ScrollDown]);
        }
        let mut core = core(Family::Xbox);
        assert_eq!(axis(&mut core, ABS_GAS, 255), [PageDown]);
        assert_eq!(axis(&mut core, ABS_BRAKE, 255), [PageUp]);
    }

    #[test]
    fn a_touchpad_on_the_hat_axes_needs_a_real_push() {
        let mut core = Core::default();
        let pad = Pad {
            path: PATH.into(),
            name: "Steam Deck".into(),
            vendor: None,
            product: None,
            family: Family::Xbox,
        };
        core.add(&pad, [(ABS_HAT0X, (-32767, 32767))].into());
        assert_eq!(axis(&mut core, ABS_HAT0X, 300), []);
        assert_eq!(axis(&mut core, ABS_HAT0X, 32_000), [Right]);
    }
}
