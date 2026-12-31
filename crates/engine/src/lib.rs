//! LoadKit engine.
//!
//! The Rust side of LoadKit. It runs as a sidecar next to the Electron shell and talks to it over
//! JSON lines on stdio (see [`protocol`]). It owns controller input ([`input`]) and the Steam
//! handoff ([`session`]).

pub mod input;
pub mod protocol;
#[cfg(target_os = "linux")]
pub mod serve;
pub mod session;
#[cfg(target_os = "linux")]
mod sys;

/// The engine's version, as the shell reads it in the handshake.
pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
