//! The Steam handoff: whose controller it is, LoadKit's or a game's (LOAD-166).
//!
//! Two decisions, both made from gamescope's focus, and both free of I/O so they can be tested:
//!
//! - [`gate`]: does a press belong to LoadKit, or to the game or Steam menu in front of it?
//! - [`arbiter`]: when does LoadKit hold Steam Input's pin (`steam://forceinputappid/<id>`)?
//!
//! `linux` feeds them. The measurements behind the rules are in the desktop app's
//! `src/main/steam/force-input.ts` and `src/main/gamepad/game-gate.ts`, which do the same job while the
//! engine is off.

pub mod arbiter;
pub mod focus;
pub mod gate;
#[cfg(target_os = "linux")]
pub mod linux;

/// Steam's own UI, as gamescope's focused app and as a pin target.
pub const STEAM_UI_APP: u32 = 769;
