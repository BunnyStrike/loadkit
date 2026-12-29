//! Replays every session in `tests/replays` and compares what comes out, line for line, with the
//! `.expected` file next to it (`<ms> <intent> <node>...`).

use std::fs;
use std::path::Path;

use loadkit_engine::input::session::replay;

#[test]
fn recorded_sessions_produce_the_expected_intents() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/replays");
    let mut sessions: Vec<_> = fs::read_dir(&dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "jsonl"))
        .collect();
    sessions.sort();
    assert!(!sessions.is_empty(), "no sessions in {}", dir.display());

    let mut failures = Vec::new();
    for session in sessions {
        let name = session.file_stem().unwrap().to_string_lossy().into_owned();
        let expected = fs::read_to_string(session.with_extension("expected"))
            .unwrap_or_else(|err| panic!("{name}.expected: {err}"));
        let produced = replay(&fs::read_to_string(&session).unwrap())
            .unwrap_or_else(|err| panic!("{name}: {err}"));
        let produced: Vec<String> = produced
            .iter()
            .map(|p| {
                format!(
                    "{} {} {}",
                    p.t,
                    serde_json::to_value(p.intent).unwrap().as_str().unwrap(),
                    p.sources.join(" ")
                )
            })
            .collect();
        if produced != expected.lines().collect::<Vec<_>>() {
            failures.push(format!(
                "{name}\n--- expected\n{expected}--- produced\n{}\n",
                produced.join("\n")
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
