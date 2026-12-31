//! `loadkit-engine` runs as LoadKit's sidecar. For people:
//!
//! - `loadkit-engine record [--steam-slots FILE]` writes a session of every controller to stdout.
//! - `loadkit-engine replay FILE` prints the intents a session produces.

use std::process::ExitCode;

use loadkit_engine::input::session;

const USAGE: &str =
    "usage: loadkit-engine serve | record [--steam-slots FILE] | replay FILE | --version";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let result = match args.as_slice() {
        ["--version"] => {
            println!("{}", loadkit_engine::version());
            Ok(())
        }
        ["replay", file] => replay(file),
        #[cfg(target_os = "linux")]
        ["serve", rest @ ..] => linux::serve(rest),
        #[cfg(target_os = "linux")]
        ["record", rest @ ..] => linux::record(rest),
        _ => Err(USAGE.to_string()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

fn replay(file: &str) -> Result<(), String> {
    let text = std::fs::read_to_string(file).map_err(|err| format!("{file}: {err}"))?;
    for produced in session::replay(&text)? {
        println!(
            "{}",
            serde_json::to_string(&produced).map_err(|err| err.to_string())?
        );
    }
    Ok(())
}

#[cfg(target_os = "linux")]
mod linux {
    use std::io::Write;
    use std::path::PathBuf;

    use loadkit_engine::input::linux::{Closed, Config, Reader, Sink};
    use loadkit_engine::input::session::Entry;
    use loadkit_engine::protocol::Event;
    use loadkit_engine::serve::{self, Places};

    use super::USAGE;

    pub fn serve(args: &[&str]) -> Result<(), String> {
        let places = match args {
            [] => Places::default(),
            // For the tests, which stand in pipes for devices and folders for processes.
            ["--sysfs", sysfs, "--dev", dev, "--proc", proc] => Places {
                sysfs: sysfs.into(),
                dev: dev.into(),
                proc: proc.into(),
            },
            _ => return Err(USAGE.to_string()),
        };
        serve::serve(places).map_err(|err| err.to_string())
    }

    pub fn record(args: &[&str]) -> Result<(), String> {
        let steam_slot_file = match args {
            [] => std::env::var_os("SteamVirtualGamepadInfo").map(PathBuf::from),
            ["--steam-slots", file] => Some(file.into()),
            _ => return Err(USAGE.to_string()),
        };
        let Places { sysfs, dev, .. } = Places::default();
        let config = Config {
            sysfs,
            dev,
            steam_slot_file,
            debug: false,
        };
        eprintln!("Recording every controller. Press Ctrl+C to stop.");
        Reader::new(config, Recorder).run();
        Ok(())
    }

    struct Recorder;

    impl Sink for Recorder {
        fn event(&mut self, event: Event) -> Result<(), Closed> {
            if let Event::Log { message } = event {
                eprintln!("{message}");
            }
            Ok(())
        }

        fn raw(&mut self, entry: Entry) -> Result<(), Closed> {
            let line = serde_json::to_string(&entry).map_err(|_| Closed)?;
            writeln!(std::io::stdout(), "{line}").map_err(|_| Closed)
        }

        fn wants_every_pad(&self) -> bool {
            true
        }
    }
}
