//! When LoadKit holds Steam Input's pin.
//!
//! LoadKit pins the controller to itself so its UI gets the gamepad layout, but a pin held while a game
//! runs leaves that game with no controller. So LoadKit lets go right before it starts a Steam game, and
//! never takes the pin while another Steam game runs. While held, the pin follows gamescope's focused app,
//! or no pad could move Steam's menu (LOAD-157).

use super::STEAM_UI_APP;

/// Steam chooses a layout again on focus changes, so a focus while holding pins again, at most this often.
const REFRESH_MS: u64 = 5000;
/// How often to look whether a running game has ended, so LoadKit can take the pad back.
const RECHECK_MS: u64 = 2000;
/// The same with LoadKit in front: the player is waiting for it.
const RECHECK_IN_FRONT_MS: u64 = 250;
/// Steam takes a few seconds to start a game. A focus in that gap must not take the pad back.
const LAUNCH_GRACE_MS: u64 = 30_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Act {
    /// Give the controller to this app.
    Pin(u32),
    /// Let Steam decide.
    Release,
}

pub struct Arbiter {
    /// LoadKit's own Steam app id, which is also what its child games run under.
    own: u32,
    held: bool,
    launched_at: Option<u64>,
    refreshed_at: Option<u64>,
    recheck_at: Option<u64>,
    front: Option<u32>,
}

impl Arbiter {
    pub fn new(own: u32) -> Arbiter {
        Arbiter {
            own,
            held: false,
            launched_at: None,
            refreshed_at: None,
            recheck_at: None,
            front: None,
        }
    }

    /// Take over from the app, or from an engine before this one. `held`: LoadKit's pin is already set.
    /// `launched_at`: when LoadKit last started a Steam game, if it did.
    pub fn adopt(&mut self, held: bool, launched_at: Option<u64>, now: u64) -> Vec<Act> {
        self.held = held;
        self.launched_at = launched_at;
        // The focus may have moved before we knew of the pin, and then nothing else says so again.
        match self.front {
            Some(app) if held => self.focused_app(app, now),
            _ => vec![],
        }
    }

    /// When to call [`Arbiter::claim`] again.
    pub fn recheck_at(&self) -> Option<u64> {
        self.recheck_at
    }

    /// LoadKit wants the pad: its window got the focus, or a recheck is due.
    pub fn claim(&mut self, now: u64, other_game: bool) -> Vec<Act> {
        if other_game {
            self.launched_at = None; // It appeared. From now on its exit decides.
        }
        let launching = self
            .launched_at
            .is_some_and(|at| now < at + LAUNCH_GRACE_MS);
        if other_game || launching {
            let in_front = self.front == Some(self.own);
            self.recheck_at = Some(
                now + if in_front {
                    RECHECK_IN_FRONT_MS
                } else {
                    RECHECK_MS
                },
            );
            return self.let_go();
        }
        self.recheck_at = None;
        if self.held && self.refreshed_at.is_some_and(|at| now < at + REFRESH_MS) {
            return vec![];
        }
        self.refreshed_at = Some(now);
        self.held = true;
        vec![Act::Pin(if self.front == Some(STEAM_UI_APP) {
            STEAM_UI_APP
        } else {
            self.own
        })]
    }

    /// Gamescope's focused app changed.
    pub fn focused_app(&mut self, app: u32, now: u64) -> Vec<Act> {
        let was = self.front.replace(app);
        if app == self.own && self.recheck_at.is_some() {
            self.recheck_at = Some(now);
        }
        if !self.held {
            return vec![];
        }
        if app == STEAM_UI_APP {
            return vec![Act::Pin(STEAM_UI_APP)];
        }
        if app == self.own {
            return if was == Some(STEAM_UI_APP) {
                vec![Act::Pin(self.own)]
            } else {
                vec![]
            };
        }
        // A bare release changes nothing until the next focus change, so the app gets its own controls first.
        self.held = false;
        self.recheck_at = None;
        vec![Act::Pin(app), Act::Release]
    }

    /// LoadKit is about to start a Steam game.
    pub fn launching(&mut self, now: u64) -> Vec<Act> {
        self.launched_at = Some(now);
        self.recheck_at = None;
        self.let_go()
    }

    /// The launch never went out. Claim the pad after this.
    pub fn launch_failed(&mut self) {
        self.launched_at = None;
    }

    fn let_go(&mut self) -> Vec<Act> {
        if std::mem::take(&mut self.held) {
            vec![Act::Release]
        } else {
            vec![]
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Act::{Pin, Release};
    use super::*;

    const OWN: u32 = 3_219_050_300;

    fn holding() -> Arbiter {
        let mut arbiter = Arbiter::new(OWN);
        assert_eq!(arbiter.claim(0, false), [Pin(OWN)]);
        arbiter
    }

    #[test]
    fn lets_go_before_a_launch_and_waits_for_the_game_to_show_up() {
        let mut arbiter = holding();
        assert_eq!(arbiter.launching(0), [Release]);
        assert_eq!(arbiter.launching(0), []);
        // A Steam prompt closing hands the focus back.
        assert_eq!(arbiter.claim(100, false), []);
        assert!(arbiter.recheck_at().is_some());
        // It never did.
        assert_eq!(arbiter.claim(LAUNCH_GRACE_MS, false), [Pin(OWN)]);
        assert_eq!(arbiter.recheck_at(), None);
    }

    #[test]
    fn takes_the_pad_back_at_once_when_the_launch_failed() {
        let mut arbiter = holding();
        arbiter.launching(0);
        arbiter.launch_failed();
        assert_eq!(arbiter.claim(1, false), [Pin(OWN)]);
    }

    #[test]
    fn never_holds_while_another_game_runs_and_takes_the_pad_back_after() {
        let mut arbiter = holding();
        assert_eq!(arbiter.claim(10_000, true), [Release]);
        assert_eq!(arbiter.claim(12_000, true), []);
        assert_eq!(arbiter.recheck_at(), Some(14_000));
        assert_eq!(arbiter.claim(14_000, false), [Pin(OWN)]);
    }

    #[test]
    fn looks_again_sooner_with_loadkit_in_front() {
        let mut arbiter = Arbiter::new(OWN);
        arbiter.claim(0, true);
        assert_eq!(arbiter.focused_app(OWN, 500), []);
        assert_eq!(arbiter.recheck_at(), Some(500));
        arbiter.claim(500, true);
        assert_eq!(arbiter.recheck_at(), Some(500 + RECHECK_IN_FRONT_MS));
    }

    #[test]
    fn a_launch_ends_the_rechecks() {
        let mut arbiter = Arbiter::new(OWN);
        arbiter.claim(0, true);
        arbiter.launching(1);
        assert_eq!(arbiter.recheck_at(), None);
    }

    #[test]
    fn pins_again_on_focus_at_most_every_five_seconds() {
        let mut arbiter = holding();
        assert_eq!(arbiter.claim(1000, false), []);
        assert_eq!(arbiter.claim(REFRESH_MS, false), [Pin(OWN)]);
    }

    #[test]
    fn follows_steams_menu_while_holding() {
        let mut arbiter = holding();
        assert_eq!(arbiter.focused_app(OWN, 0), []);
        assert_eq!(arbiter.focused_app(STEAM_UI_APP, 1), [Pin(STEAM_UI_APP)]);
        // LoadKit's window can get the focus around the menu.
        assert_eq!(arbiter.claim(REFRESH_MS, false), [Pin(STEAM_UI_APP)]);
        assert_eq!(arbiter.focused_app(OWN, 2), [Pin(OWN)]);
    }

    #[test]
    fn gives_another_app_its_own_controls_before_letting_go() {
        let mut arbiter = holding();
        assert_eq!(arbiter.focused_app(70, 0), [Pin(70), Release]);
        // Steam handles its own menu over a game.
        assert_eq!(arbiter.focused_app(STEAM_UI_APP, 1), []);
        assert_eq!(arbiter.focused_app(70, 2), []);
    }

    #[test]
    fn a_restarted_engine_lets_go_of_the_pin_the_last_one_left() {
        let mut arbiter = Arbiter::new(OWN);
        assert_eq!(arbiter.adopt(true, None, 0), []);
        assert_eq!(arbiter.claim(0, true), [Release]);
        // Nor does it take the pad from a game that is still starting.
        assert_eq!(arbiter.adopt(false, Some(0), 0), []);
        assert_eq!(arbiter.claim(100, false), []);
    }

    #[test]
    fn a_pin_it_takes_over_follows_what_is_already_in_front() {
        let after = |app| {
            let mut arbiter = Arbiter::new(OWN);
            assert_eq!(arbiter.focused_app(app, 0), []);
            arbiter.adopt(true, None, 1)
        };
        assert_eq!(after(70), [Pin(70), Release]);
        assert_eq!(after(STEAM_UI_APP), [Pin(STEAM_UI_APP)]);
        assert_eq!(after(OWN), []);
    }
}
