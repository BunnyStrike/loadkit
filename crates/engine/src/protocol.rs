//! What the shell and the engine say to each other: one JSON object per line, in both directions.
//!
//! - The shell sends requests: `{"id":1,"method":"v1.engine.hello","params":{}}`.
//! - Each request gets exactly one reply: `{"id":1,"result":{}}` or `{"id":1,"error":{"code","message"}}`.
//! - The engine also sends events, which have no id: `{"event":"v1.input.intent","params":{}}`.
//!
//! Names carry their version. A change that would break an older shell gets a new `v2.` name.
//! `tests/protocol-v1.jsonl` holds one of each message; the desktop app's tests read the same file.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::input::intent::NavIntent;
use crate::session::gate::{Via, Why};

/// Sent in the handshake. The shell refuses an engine whose number it does not know.
pub const PROTOCOL: u32 = 1;

#[derive(Debug, Deserialize)]
pub struct Request {
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StartParams {
    /// Steam's slot file (`SteamVirtualGamepadInfo`), which lists the pads Steam wraps.
    pub steam_slot_file: Option<String>,
    /// Log button and axis codes that no mapping table knows.
    pub debug: bool,
}

/// `v1.session.start`. Send it before `v1.input.start`, so no press gets past the gate.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionParams {
    /// LoadKit's own Steam app id, when Steam started it. Without one there is nothing to pin.
    pub app_id: Option<u32>,
    /// The process that owns LoadKit's window.
    pub loadkit_pid: u32,
    /// The X displays to look for gamescope on, in order.
    pub displays: Vec<String>,
    pub window_focused: bool,
    /// LoadKit's own runner has a game going.
    pub runner_running: bool,
}

/// `v1.session.adopt`: what the app did before the engine took over. Send it once the session has started.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdoptParams {
    /// LoadKit's pin is already set.
    pub pinned: bool,
    /// How long ago LoadKit started a Steam game, if it did. It may not have shown up yet.
    pub launched_ms_ago: Option<u64>,
}

/// `v1.session.window`.
#[derive(Debug, Deserialize)]
pub struct WindowParams {
    pub focused: bool,
}

/// `v1.session.runner`.
#[derive(Debug, Deserialize)]
pub struct RunnerParams {
    pub running: bool,
}

#[derive(Debug, Serialize)]
pub struct ReplyError {
    pub code: &'static str,
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum Reply {
    Ok { id: u64, result: Value },
    Err { id: u64, error: ReplyError },
}

/// A controller the engine holds open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PadInfo {
    pub path: String,
    pub name: String,
    pub vendor: Option<String>,
    pub product: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LastIntent {
    pub intent: NavIntent,
    pub at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LastError {
    pub message: String,
    pub at: u64,
}

/// Counters for the diagnostics snapshot. Times are Unix milliseconds. The meaning of each field is
/// documented on `GamepadReaderSnapshot` in the desktop app's `shared/types.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputState {
    pub events_read: u64,
    pub intents_emitted: u64,
    pub last_intent: Option<LastIntent>,
    pub last_event_at: Option<u64>,
    pub errors: u64,
    pub last_error: Option<LastError>,
    pub rescans: u64,
    pub last_rescan_at: Option<u64>,
    pub stale_hold_releases: u64,
    pub stream_ends: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "event", content = "params")]
pub enum Event {
    /// One press, or one repeat of a held one. `sources` are the device nodes holding it, and `at` is
    /// CLOCK_MONOTONIC milliseconds, so a shell that fell behind can tell a repeat is out of date.
    #[serde(rename = "v1.input.intent")]
    Intent {
        intent: NavIntent,
        repeat: bool,
        sources: Vec<String>,
        at: u64,
    },
    /// A press that belongs to what is in front of LoadKit. Only while a session runs.
    #[serde(rename = "v1.input.held")]
    Held {
        intent: NavIntent,
        sources: Vec<String>,
        at: u64,
    },
    /// The controllers held open. Sent after the first scan, then on every change.
    #[serde(rename = "v1.input.devices")]
    Devices { devices: Vec<PadInfo> },
    /// The counters, at most once a second and only when something changed.
    #[serde(rename = "v1.input.state")]
    State(InputState),
    /// Whose the controller is, on every change: `held` means what is in front of LoadKit has it.
    #[serde(rename = "v1.session.gate")]
    Gate { held: bool, via: Via, why: Why },
    /// Steam was told whose controls to use: `app_id`'s, or without one, its own choice again.
    #[serde(rename = "v1.session.steamInput", rename_all = "camelCase")]
    SteamInput {
        app_id: Option<u32>,
        url: String,
        via: &'static str,
        /// Set when Steam could not be reached.
        error: Option<String>,
    },
    #[serde(rename = "v1.engine.log")]
    Log { message: String },
}
