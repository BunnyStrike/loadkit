//! Does a press belong to LoadKit, or to what is in front of it?
//!
//! LoadKit hears every controller all the time, also while a game has the screen, so each press is
//! checked. The answer comes from gamescope's focus, which is pushed to us, so the usual check costs
//! nothing and the pad is LoadKit's again the moment gamescope says so. Only "something else is in
//! front, is it a game?" needs a look at the running processes. It runs on its own thread
//! ([`super::linux`]), and a press that needs it waits for the answer without holding up the reader.

use serde::Serialize;

use super::focus::Front;
use super::STEAM_UI_APP;

/// A look at the processes is not trusted for longer than this: a game can start or end at any time.
const FRESH_MS: u64 = 250;
/// With no answer for this long, presses go through: a pad that wrongly stops working in LoadKit is worse
/// than one that leaks.
pub const GIVE_UP_MS: u64 = 2000;

/// What decided.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Via {
    Gamescope,
    /// LoadKit's own window focus, when gamescope can't say (a desktop session).
    Focus,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    /// Steam's UI has the focus. Its menu can be open over a window that is still in front.
    SteamUi,
    Loadkit,
    GameRunning,
    /// LoadKit started what is in front.
    LoadkitChild,
    Other,
    Focus,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Decision {
    pub held: bool,
    pub via: Via,
    pub why: Why,
}

/// What the running processes say.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Processes {
    /// Steam runs a game other than LoadKit.
    pub game: bool,
    /// The window in front descends from LoadKit.
    pub front_is_child: bool,
}

/// A request to look at the processes. The answer goes back with [`Gate::looked`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Look {
    pub id: u64,
    pub front_pid: Option<u32>,
}

pub struct Gate {
    loadkit_pid: u32,
    front: Option<Front>,
    window_focused: bool,
    /// LoadKit's own runner has a game going.
    runner: bool,
    processes: Option<Processes>,
    looked_at: u64,
    /// The look in flight, and when it was asked for.
    asked: Option<(u64, u64)>,
    looks: u64,
    /// What was last announced.
    said: Decision,
}

/// What a check found, and what the caller has to do about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Checked {
    /// `None` while a look is under way: ask again when it is in.
    pub held: Option<bool>,
    /// Set when the decision changed.
    pub news: Option<Decision>,
    pub look: Option<Look>,
}

impl Gate {
    pub fn new(loadkit_pid: u32, window_focused: bool, runner: bool) -> Gate {
        Gate {
            loadkit_pid,
            front: None,
            window_focused,
            runner,
            processes: None,
            looked_at: 0,
            asked: None,
            looks: 0,
            said: Decision {
                held: false,
                via: Via::Focus,
                why: Why::Focus,
            },
        }
    }

    pub fn front(&self) -> Option<Front> {
        self.front
    }

    pub fn window_focused(&self) -> bool {
        self.window_focused
    }

    pub fn set_front(&mut self, front: Option<Front>, now: u64) -> Checked {
        if front != self.front {
            self.front = front;
            self.forget();
        }
        self.check(now)
    }

    pub fn set_window_focused(&mut self, focused: bool, now: u64) -> Checked {
        if focused != self.window_focused {
            self.window_focused = focused;
            self.forget();
        }
        self.check(now)
    }

    pub fn set_runner(&mut self, running: bool, now: u64) -> Checked {
        self.runner = running;
        self.check(now)
    }

    /// The answer to a [`Look`]. One that was overtaken by a change of focus is dropped.
    pub fn looked(&mut self, id: u64, processes: Processes, now: u64) -> Checked {
        if self.asked.is_some_and(|(asked, _)| asked == id) {
            self.asked = None;
            self.processes = Some(processes);
            self.looked_at = now;
        }
        self.check(now)
    }

    /// Decides for a press made now.
    pub fn check(&mut self, now: u64) -> Checked {
        let (decision, needs_look) = self.decide(now);
        let look = (needs_look && self.asked.is_none()).then(|| {
            self.looks += 1;
            self.asked = Some((self.looks, now));
            Look {
                id: self.looks,
                front_pid: self.front.and_then(|front| front.pid),
            }
        });
        let Some(decision) = decision else {
            return Checked {
                held: None,
                news: None,
                look,
            };
        };
        let news = (decision != self.said).then_some(decision);
        self.said = decision;
        Checked {
            held: Some(decision.held),
            news,
            look,
        }
    }

    fn forget(&mut self) {
        self.processes = None;
        self.asked = None;
    }

    /// The decision, if there is one, and whether the processes need another look.
    fn decide(&self, now: u64) -> (Option<Decision>, bool) {
        let say = |held, via, why| Some(Decision { held, via, why });
        let via = match self.front {
            Some(front) => {
                if front.app == Some(STEAM_UI_APP) {
                    return (say(true, Via::Gamescope, Why::SteamUi), false);
                }
                if front.pid == Some(self.loadkit_pid) {
                    return (say(false, Via::Gamescope, Why::Loadkit), false);
                }
                Via::Gamescope
            }
            None if self.window_focused => return (say(false, Via::Focus, Why::Focus), false),
            None => Via::Focus,
        };
        if self.runner {
            return (say(true, via, Why::GameRunning), false);
        }
        if let Some((_, since)) = self.asked {
            if now >= since + GIVE_UP_MS {
                return (say(false, Via::Failed, Why::Failed), false);
            }
        }
        let fresh = self.processes.filter(|_| now < self.looked_at + FRESH_MS);
        let Some(processes) = fresh else {
            return (None, true);
        };
        let decision = if processes.game {
            say(true, via, Why::GameRunning)
        } else if via == Via::Focus {
            say(false, via, Why::Focus)
        } else if processes.front_is_child {
            say(true, via, Why::LoadkitChild)
        } else {
            say(false, via, Why::Other)
        };
        (decision, false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOADKIT: u32 = 100;
    const GAME: u32 = 200;
    const NO_GAME: Processes = Processes {
        game: false,
        front_is_child: false,
    };
    const RUNNING: Processes = Processes {
        game: true,
        front_is_child: false,
    };

    fn front(pid: u32, app: u32) -> Option<Front> {
        Some(Front {
            pid: Some(pid),
            app: Some(app),
        })
    }

    fn gate() -> Gate {
        Gate::new(LOADKIT, true, false)
    }

    /// Puts something in front and answers the look it asks for.
    fn behind(gate: &mut Gate, pid: u32, processes: Processes) -> Checked {
        let look = gate.set_front(front(pid, 70), 0).look.expect("a look");
        assert_eq!(look.front_pid, Some(pid));
        gate.looked(look.id, processes, 0)
    }

    #[test]
    fn holds_presses_for_a_game_and_gives_the_pad_back_the_moment_loadkit_is_in_front() {
        let mut gate = gate();
        let held = behind(&mut gate, GAME, RUNNING);
        assert_eq!(held.held, Some(true));
        assert_eq!(held.news.unwrap().why, Why::GameRunning);
        // No look at the processes: Half-Life's take a while to wind down (LOAD-159).
        let back = gate.set_front(front(LOADKIT, 5), 1);
        assert_eq!(
            back,
            Checked {
                held: Some(false),
                news: Some(Decision {
                    held: false,
                    via: Via::Gamescope,
                    why: Why::Loadkit
                }),
                look: None
            }
        );
        assert_eq!(gate.check(2).news, None);
    }

    #[test]
    fn holds_presses_while_steams_menu_is_open_over_loadkit() {
        let mut gate = gate();
        gate.set_front(front(LOADKIT, 5), 0);
        let open = gate.set_front(front(LOADKIT, STEAM_UI_APP), 1);
        assert_eq!(open.held, Some(true));
        assert_eq!(open.news.unwrap().why, Why::SteamUi);
        assert_eq!(gate.set_front(front(LOADKIT, 5), 2).held, Some(false));
    }

    #[test]
    fn holds_presses_for_what_loadkit_started_but_not_for_other_windows() {
        let child = Processes {
            game: false,
            front_is_child: true,
        };
        assert_eq!(
            behind(&mut gate(), GAME, child).news.unwrap().why,
            Why::LoadkitChild
        );
        let other = behind(&mut gate(), GAME, NO_GAME);
        assert_eq!(other.held, Some(false));
        assert_eq!(other.news.unwrap().why, Why::Other);
        let mut runner = Gate::new(LOADKIT, true, true);
        assert_eq!(runner.set_front(front(GAME, 70), 0).held, Some(true));
        assert_eq!(runner.set_front(front(LOADKIT, 5), 0).held, Some(false));
    }

    #[test]
    fn uses_loadkits_own_focus_without_gamescope() {
        let mut gate = gate();
        assert_eq!(gate.check(0).held, Some(false));
        let look = gate.set_window_focused(false, 0).look.unwrap();
        assert_eq!(gate.looked(look.id, RUNNING, 0).held, Some(true));
        assert_eq!(gate.set_window_focused(true, 0).held, Some(false));
        let look = gate.set_window_focused(false, 0).look.unwrap();
        assert_eq!(gate.looked(look.id, NO_GAME, 0).held, Some(false));
    }

    #[test]
    fn waits_for_the_first_look_and_lets_go_if_it_never_comes() {
        let mut gate = gate();
        gate.set_front(front(GAME, 70), 0);
        let waiting = gate.check(GIVE_UP_MS - 1);
        assert_eq!(
            (waiting.held, waiting.news, waiting.look),
            (None, None, None)
        );
        let late = gate.check(GIVE_UP_MS);
        assert_eq!(late.held, Some(false));
        assert_eq!(late.news.unwrap().via, Via::Failed);
    }

    #[test]
    fn a_game_that_started_since_the_last_look_is_not_missed() {
        // Nothing else says so when the focus does not move, as on a desktop.
        let mut gate = gate();
        let look = gate.set_window_focused(false, 0).look.unwrap();
        assert_eq!(gate.looked(look.id, NO_GAME, 0).held, Some(false));
        assert_eq!(gate.check(FRESH_MS - 1).held, Some(false));
        let pressed = gate.check(60_000);
        assert_eq!(pressed.held, None);
        assert_eq!(gate.check(60_001).look, None, "one look at a time");
        let answer = gate.looked(pressed.look.unwrap().id, RUNNING, 60_002);
        assert_eq!(answer.held, Some(true));
    }

    #[test]
    fn drops_a_look_that_a_change_of_focus_overtook() {
        let mut gate = gate();
        let old = gate.set_front(front(GAME, 70), 0).look.unwrap();
        let new = gate.set_front(front(GAME + 1, 80), 1).look.unwrap();
        let still = gate.looked(old.id, NO_GAME, 2);
        assert_eq!(still.held, None);
        assert_eq!(still.news, None);
        assert!(gate.looked(new.id, RUNNING, 3).news.unwrap().held);
    }
}
