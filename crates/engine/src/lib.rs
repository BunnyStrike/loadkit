//! LoadKit engine.
//!
//! The Rust side of LoadKit. It runs as a sidecar next to the Electron shell and talks to it over
//! JSON lines on stdio (see [`protocol`]). It owns controller input ([`input`]); the Steam handoff
//! follows with LOAD-166.

pub mod input;
pub mod protocol;
#[cfg(target_os = "linux")]
pub mod serve;

/// The engine's version, as the shell reads it in the handshake.
pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
