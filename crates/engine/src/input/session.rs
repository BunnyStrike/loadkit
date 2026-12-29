//! Recorded input sessions: one JSON object per line.
//!
//! `loadkit-engine record` writes one on a device; `loadkit-engine replay` prints the intents it
//! produces. The sessions in `tests/replays` run in CI. A recording holds controller names, ids and
//! events and Steam's list of wrapped pads, and nothing else from the machine.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::core::{Core, Fired, Raw};
use super::discovery::{choose, Pad, Ranges};
use super::intent::NavIntent;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entry {
    /// Milliseconds since the recording started.
    #[serde(default)]
    pub t: u64,
    #[serde(flatten)]
    pub what: What,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum What {
    /// For people: where the session came from.
    Note(String),
    /// Every controller present, before the engine chooses which to read.
    #[serde(rename_all = "camelCase")]
    Scan { pads: Vec<Pad>, steam_slots: String },
    /// A pad was opened. Each range is an axis code with its min and max.
    Open {
        path: String,
        ranges: Vec<(u16, i32, i32)>,
    },
    /// A pad stopped answering.
    Gone(String),
    /// One raw event: path, type, code, value.
    Ev(String, u16, u16, i32),
    /// Nothing more happened until here.
    End(()),
}

/// One intent a replay produced.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Produced {
    pub t: u64,
    pub intent: NavIntent,
    pub sources: Vec<String>,
}

/// Runs a session through the same choice of pads and the same [`Core`] as the live reader.
pub fn replay(text: &str) -> Result<Vec<Produced>, String> {
    let mut core = Core::default();
    let mut chosen: Vec<Pad> = Vec::new();
    let mut opened: BTreeMap<String, Ranges> = BTreeMap::new();
    let mut out = Vec::new();
    let mut last = 0;
    for (index, line) in text
        .lines()
        .enumerate()
        .filter(|(_, line)| !line.trim().is_empty())
    {
        let entry: Entry =
            serde_json::from_str(line).map_err(|err| format!("line {}: {err}", index + 1))?;
        let t = entry.t;
        if matches!(entry.what, What::Note(_)) {
            continue;
        }
        if t < last {
            return Err(format!("line {}: time runs backwards", index + 1));
        }
        last = t;
        let mut push = |t: u64, fired: Vec<Fired>| {
            out.extend(fired.into_iter().map(|f| Produced {
                t,
                intent: f.intent,
                sources: f.sources,
            }));
        };
        while let Some(due) = core.next_deadline().filter(|due| *due < t) {
            push(due, core.tick(due));
        }
        match entry.what {
            What::Note(_) => {}
            What::Scan { pads, steam_slots } => {
                opened.retain(|path, _| pads.iter().any(|pad| pad.path == *path));
                let before = std::mem::replace(&mut chosen, choose(pads, &steam_slots));
                for pad in before.iter().filter(|pad| !chosen.contains(pad)) {
                    core.remove(&pad.path);
                }
                // A recording opens every pad at once, so one chosen later has no `open` of its own.
                for pad in chosen.iter().filter(|pad| !before.contains(pad)) {
                    if let Some(ranges) = opened.get(&pad.path) {
                        core.add(pad, ranges.clone());
                    }
                }
                push(t, core.tick(t));
            }
            What::Open { path, ranges } => {
                let ranges: Ranges = ranges
                    .into_iter()
                    .map(|(code, min, max)| (code, (min, max)))
                    .collect();
                if let Some(pad) = chosen.iter().find(|pad| pad.path == path) {
                    core.add(pad, ranges.clone());
                }
                opened.insert(path, ranges);
            }
            What::Gone(path) => {
                opened.remove(&path);
                core.remove(&path);
                push(t, core.tick(t));
            }
            What::Ev(path, kind, code, value) => {
                let raw: Raw = (kind, code, value);
                push(t, core.event(&path, raw, t, &mut |_| {}));
            }
            What::End(()) => push(t, core.tick(t)),
        }
    }
    Ok(out)
}
