//! What a press means to LoadKit, and when a held one repeats.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

/// The desktop app's `NavIntent` (`shared/types.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NavIntent {
    Up,
    Down,
    Left,
    Right,
    Confirm,
    Back,
    AltAction,
    Search,
    Menu,
    TabPrev,
    TabNext,
    ScrollUp,
    ScrollDown,
    ScrollLeft,
    ScrollRight,
    PageUp,
    PageDown,
}

/// A held direction repeats after this long, then every [`REPEAT_EVERY`].
pub const INITIAL_DELAY: u64 = 400;
pub const REPEAT_EVERY: u64 = 120;

impl NavIntent {
    /// How long a held intent waits before it fires again; `None` fires once per press.
    fn repeat_after(self, repeating: bool) -> Option<u64> {
        use NavIntent::*;
        match self {
            Up | Down | Left | Right if !repeating => Some(INITIAL_DELAY),
            Up | Down | Left | Right => Some(REPEAT_EVERY),
            ScrollUp | ScrollDown | ScrollLeft | ScrollRight | PageUp | PageDown => {
                Some(REPEAT_EVERY)
            }
            Confirm | Back | AltAction | Search | Menu | TabPrev | TabNext => None,
        }
    }
}

/// Turns "what is held, on any pad" into presses and repeats.
#[derive(Debug, Default)]
pub struct Repeater {
    active: BTreeMap<NavIntent, Active>,
}

#[derive(Debug)]
struct Active {
    last: u64,
    repeating: bool,
}

impl Repeater {
    /// The intents that fire now, given everything held now.
    /// The flag is true for a repeat.
    pub fn update(&mut self, held: &BTreeSet<NavIntent>, now: u64) -> Vec<(NavIntent, bool)> {
        self.active.retain(|intent, _| held.contains(intent));
        let mut fire = Vec::new();
        for &intent in held {
            match self.active.get_mut(&intent) {
                None => {
                    self.active.insert(
                        intent,
                        Active {
                            last: now,
                            repeating: false,
                        },
                    );
                    fire.push((intent, false));
                }
                Some(active) => {
                    let due = intent
                        .repeat_after(active.repeating)
                        .map(|after| active.last + after);
                    if due.is_some_and(|due| now >= due) {
                        *active = Active {
                            last: now,
                            repeating: true,
                        };
                        fire.push((intent, true));
                    }
                }
            }
        }
        fire
    }

    /// When the next repeat is due.
    pub fn next_due(&self) -> Option<u64> {
        self.active
            .iter()
            .filter_map(|(intent, active)| {
                Some(active.last + intent.repeat_after(active.repeating)?)
            })
            .min()
    }
}
