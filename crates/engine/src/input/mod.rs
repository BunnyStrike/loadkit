//! Controller input.
//!
//! [`core`] turns raw evdev events into navigation intents and does no I/O, so a recorded session
//! ([`session`]) replays through exactly the code that runs on a device. `linux` feeds it from
//! `/dev/input`.

pub mod codes;
pub mod core;
pub mod discovery;
pub mod intent;
#[cfg(target_os = "linux")]
pub mod linux;
pub mod mapping;
pub mod session;
#[cfg(target_os = "linux")]
mod sys;
