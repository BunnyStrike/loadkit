//! LoadKit engine.
//!
//! The Rust side of LoadKit. It will run as a sidecar next to the Electron shell and talk to it
//! over JSON lines on stdio. Nothing lives here yet: the first pieces (controller input, then
//! Steam handoff) arrive with LOAD-165 and LOAD-166.

/// The engine's version, as the shell will ask for it in the handshake.
pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg(test)]
mod tests {
    #[test]
    fn reports_its_version() {
        assert_eq!(super::version(), "0.0.0");
    }
}
