//! The engine's messages, byte for byte. The desktop app's tests read the same file, so neither side
//! can change the format alone.

use loadkit_engine::input::intent::NavIntent;
use loadkit_engine::protocol::*;
use loadkit_engine::session::gate::{Via, Why};
use serde_json::json;

#[test]
fn messages_match_the_shared_file() {
    let pad = |path: &str, name: &str, id: Option<(&str, &str)>| PadInfo {
        path: path.into(),
        name: name.into(),
        vendor: id.map(|(vendor, _)| vendor.into()),
        product: id.map(|(_, product)| product.into()),
    };
    let lines = [
        serde_json::to_string(&Reply::Ok {
            id: 1,
            result: json!({ "protocol": PROTOCOL, "version": "0.1.0" }),
        }),
        serde_json::to_string(&Reply::Err {
            id: 2,
            error: ReplyError {
                code: "unknown_method",
                message: "no such method: v1.nope".into(),
            },
        }),
        serde_json::to_string(&Event::Devices {
            devices: vec![
                pad(
                    "/dev/input/event20",
                    "Microsoft X-Box 360 pad 0",
                    Some(("28de", "11ff")),
                ),
                pad("/dev/input/event9", "Unnamed pad", None),
            ],
        }),
        serde_json::to_string(&Event::Intent {
            intent: NavIntent::AltAction,
            repeat: false,
            sources: vec!["/dev/input/event20".into()],
            at: 123456,
        }),
        serde_json::to_string(&Event::State(InputState {
            events_read: 42,
            intents_emitted: 3,
            last_intent: Some(LastIntent {
                intent: NavIntent::AltAction,
                at: 1_798_500_000_000,
            }),
            last_event_at: Some(1_798_500_000_001),
            errors: 1,
            last_error: Some(LastError {
                message: "cannot open pad".into(),
                at: 1_798_500_000_002,
            }),
            rescans: 2,
            last_rescan_at: Some(1_798_500_000_003),
            stale_hold_releases: 0,
            stream_ends: 0,
        })),
        serde_json::to_string(&Event::Log {
            message: "[input] hello".into(),
        }),
        serde_json::to_string(&Event::Held {
            intent: NavIntent::Down,
            sources: vec!["/dev/input/event20".into()],
            at: 123457,
        }),
        serde_json::to_string(&Event::Gate {
            held: true,
            via: Via::Gamescope,
            why: Why::SteamUi,
        }),
        serde_json::to_string(&Event::SteamInput {
            app_id: Some(3_219_050_300),
            url: "steam://forceinputappid/3219050300".into(),
            via: "steam-pipe",
            error: None,
        }),
        serde_json::to_string(&Event::SteamInput {
            app_id: None,
            url: "steam://forceinputappid/0".into(),
            via: "steam-cli",
            error: Some("no steam".into()),
        }),
    ]
    .map(Result::unwrap);
    assert_eq!(lines.join("\n") + "\n", include_str!("protocol-v1.jsonl"));
}
