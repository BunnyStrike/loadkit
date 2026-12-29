//! The sidecar itself: requests on stdin, replies and events on stdout.

use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::sync::mpsc::{self, Sender};
use std::thread;

use serde::Serialize;
use serde_json::{json, Value};

use crate::input::linux::{Closed, Config, Reader, Sink};
use crate::protocol::{Event, Reply, ReplyError, Request, StartParams, PROTOCOL};

/// Where to look for controllers. Only the tests change it.
#[derive(Clone)]
pub struct Places {
    pub sysfs: PathBuf,
    pub dev: PathBuf,
}

impl Default for Places {
    fn default() -> Places {
        Places {
            sysfs: "/sys/class/input".into(),
            dev: "/dev/input".into(),
        }
    }
}

/// Runs until stdin closes, which is how the shell ends the engine and what happens when the shell
/// dies. Returning ends the process, reader thread included.
pub fn serve(places: Places) -> io::Result<()> {
    // Input never waits for the shell to read: one thread writes, everything else queues.
    let (lines, queue) = mpsc::channel::<String>();
    thread::spawn(move || {
        let mut out = io::stdout().lock();
        for line in queue {
            if writeln!(out, "{line}").and_then(|()| out.flush()).is_err() {
                std::process::exit(0); // The shell is gone.
            }
        }
    });

    let mut started = false;
    for line in io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str::<Request>(&line) {
            Ok(request) => {
                let id = request.id;
                let reply = match handle(request, &mut started, &places, &lines) {
                    Ok(result) => Reply::Ok { id, result },
                    Err(error) => Reply::Err { id, error },
                };
                send(&lines, &reply);
            }
            // Without an id there is no request to answer.
            Err(err) => send(
                &lines,
                &Event::Log {
                    message: format!("unreadable request: {err}"),
                },
            ),
        }
    }
    Ok(())
}

fn handle(
    request: Request,
    started: &mut bool,
    places: &Places,
    lines: &Sender<String>,
) -> Result<Value, ReplyError> {
    match request.method.as_str() {
        "v1.engine.hello" => Ok(json!({ "protocol": PROTOCOL, "version": crate::version() })),
        "v1.input.start" => {
            let params = match request.params {
                Value::Null => StartParams::default(),
                params => serde_json::from_value(params).map_err(|err| ReplyError {
                    code: "bad_params",
                    message: err.to_string(),
                })?,
            };
            if std::mem::replace(started, true) {
                return Err(ReplyError {
                    code: "already_started",
                    message: "input is already running".into(),
                });
            }
            let config = Config {
                sysfs: places.sysfs.clone(),
                dev: places.dev.clone(),
                steam_slot_file: params.steam_slot_file.map(PathBuf::from),
                debug: params.debug,
            };
            let sink = Lines(lines.clone());
            thread::Builder::new()
                .name("input".into())
                .spawn(move || Reader::new(config, sink).run())
                .map_err(|err| ReplyError {
                    code: "failed",
                    message: err.to_string(),
                })?;
            Ok(json!({}))
        }
        method => Err(ReplyError {
            code: "unknown_method",
            message: format!("no such method: {method}"),
        }),
    }
}

struct Lines(Sender<String>);

impl Sink for Lines {
    fn event(&mut self, event: Event) -> Result<(), Closed> {
        self.0.send(encode(&event)).map_err(|_| Closed)
    }
}

fn send(lines: &Sender<String>, message: &impl Serialize) {
    let _ = lines.send(encode(message));
}

fn encode(message: &impl Serialize) -> String {
    serde_json::to_string(message).expect("messages always serialize")
}
