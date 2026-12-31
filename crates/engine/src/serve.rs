//! The sidecar itself: requests on stdin, replies and events on stdout.

use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, OnceLock};
use std::thread;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};

use crate::input::linux::{Closed, Config, Reader, Sink};
use crate::protocol::{
    AdoptParams, Event, Reply, ReplyError, Request, RunnerParams, SessionParams, StartParams,
    WindowParams, PROTOCOL,
};
use crate::session::linux::{Press, Session};

/// Where to look for controllers and processes. Only the tests change it.
#[derive(Clone)]
pub struct Places {
    pub sysfs: PathBuf,
    pub dev: PathBuf,
    pub proc: PathBuf,
}

impl Default for Places {
    fn default() -> Places {
        Places {
            sysfs: "/sys/class/input".into(),
            dev: "/dev/input".into(),
            proc: "/proc".into(),
        }
    }
}

/// Runs until stdin closes, which is how the shell ends the engine and what happens when the shell
/// dies. Returning ends the process, reader thread included.
pub fn serve(places: Places) -> io::Result<()> {
    // Input never waits for the shell to read: one thread writes, everything else queues.
    let (lines, queue) = mpsc::channel::<Output>();
    let session = Arc::new(OnceLock::<Session>::new());
    let ending = session.clone();
    thread::spawn(move || {
        let mut out = io::stdout().lock();
        for output in queue {
            let written = match output {
                Output::Line(line) => writeln!(out, "{line}").and_then(|()| out.flush()),
                Output::Flushed(done) => {
                    let _ = done.send(());
                    Ok(())
                }
            };
            if written.is_err() {
                // The shell is gone. This can be noticed here before stdin says so.
                if let Some(session) = ending.get() {
                    session.close();
                }
                std::process::exit(0);
            }
        }
    });

    let mut engine = Engine {
        places,
        lines: lines.clone(),
        input_started: false,
        session,
    };
    for line in io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let message: Value = serde_json::from_str(&line).unwrap_or_default();
        let Some(id) = message["id"].as_u64() else {
            // Without an id there is no request to answer.
            let message = "ignored a line that is not a request".to_string();
            send(&lines, &Event::Log { message });
            continue;
        };
        let result = serde_json::from_value::<Request>(message)
            .map_err(|err| error("bad_request", err))
            .and_then(|request| engine.handle(request));
        let reply = match result {
            Ok(result) => Reply::Ok { id, result },
            Err(error) => Reply::Err { id, error },
        };
        send(&lines, &reply);
    }

    // First of all: LoadKit may have died, and the pad then belongs to a window that is gone (LOAD-154).
    if let Some(session) = engine.session.get() {
        session.close();
    }
    // Let the last replies out, without waiting on a shell that has stopped reading.
    let (done, flushed) = mpsc::channel();
    let _ = lines.send(Output::Flushed(done));
    let _ = flushed.recv_timeout(Duration::from_millis(200));
    Ok(())
}

enum Output {
    Line(String),
    /// Answered once everything queued before it is written.
    Flushed(Sender<()>),
}

/// Ends the process when the input thread does, even by a panic, so the shell can start it again.
/// An engine that lives on without reading pads would look healthy.
struct ExitWithThread;

impl Drop for ExitWithThread {
    fn drop(&mut self) {
        std::process::exit(1);
    }
}

fn error(code: &'static str, message: impl ToString) -> ReplyError {
    ReplyError {
        code,
        message: message.to_string(),
    }
}

fn params<T: DeserializeOwned>(params: Value) -> Result<T, ReplyError> {
    serde_json::from_value(params).map_err(|err| error("bad_params", err))
}

struct Engine {
    places: Places,
    lines: Sender<Output>,
    input_started: bool,
    /// Shared with the input thread, which asks it about every press.
    session: Arc<OnceLock<Session>>,
}

impl Engine {
    fn handle(&mut self, request: Request) -> Result<Value, ReplyError> {
        match request.method.as_str() {
            "v1.engine.hello" => {
                return Ok(json!({ "protocol": PROTOCOL, "version": crate::version() }))
            }
            "v1.input.start" => self.start_input(request.params)?,
            "v1.session.start" => self.start_session(request.params)?,
            // LoadKit's window got or lost the focus.
            "v1.session.window" => {
                let WindowParams { focused } = params(request.params)?;
                self.session()?.window_focused(focused);
            }
            // LoadKit's runner started a game, or its last one ended.
            "v1.session.runner" => {
                let RunnerParams { running } = params(request.params)?;
                self.session()?.runner(running);
            }
            "v1.session.adopt" => {
                let adopted: AdoptParams = params(request.params)?;
                self.session()?.adopt(adopted);
            }
            // LoadKit wants the controller, if no game has it.
            "v1.session.claim" => self.session()?.claim(),
            // LoadKit is about to start a Steam game. The reply comes once the controller is free.
            "v1.session.launch" => {
                if !self.session()?.launch() {
                    return Err(error("slow", "Steam has not taken the release yet"));
                }
            }
            "v1.session.launchFailed" => self.session()?.launch_failed(),
            // For presses the engine does not read itself.
            "v1.session.held" => return Ok(json!({ "held": self.session()?.held() })),
            "v1.session.quit" => self.session()?.close(),
            // The shell does the handoff itself from here.
            "v1.session.stop" => self.session()?.stop(),
            method => {
                return Err(error("unknown_method", format!("no such method: {method}")));
            }
        }
        Ok(json!({}))
    }

    fn session(&self) -> Result<&Session, ReplyError> {
        self.session
            .get()
            .ok_or_else(|| error("not_started", "no session is running"))
    }

    fn start_session(&mut self, given: Value) -> Result<(), ReplyError> {
        let given: SessionParams = params(given)?;
        if self.session.get().is_some() {
            return Err(error("already_started", "a session is already running"));
        }
        let lines = self.lines.clone();
        let emit = Arc::new(move |event: Event| send(&lines, &event));
        let session = Session::start(given, self.places.proc.clone(), emit)
            .map_err(|err| error("failed", err))?;
        let _ = self.session.set(session);
        Ok(())
    }

    fn start_input(&mut self, given: Value) -> Result<(), ReplyError> {
        let given: StartParams = match given {
            Value::Null => StartParams::default(),
            given => params(given)?,
        };
        if std::mem::replace(&mut self.input_started, true) {
            return Err(error("already_started", "input is already running"));
        }
        let config = Config {
            sysfs: self.places.sysfs.clone(),
            dev: self.places.dev.clone(),
            steam_slot_file: given.steam_slot_file.map(PathBuf::from),
            debug: given.debug,
        };
        let sink = Lines {
            out: self.lines.clone(),
            session: self.session.clone(),
        };
        thread::Builder::new()
            .name("input".into())
            .spawn(move || {
                let _exit = ExitWithThread;
                Reader::new(config, sink).run()
            })
            .map_err(|err| error("failed", err))?;
        Ok(())
    }
}

/// Where the input thread's events go.
struct Lines {
    out: Sender<Output>,
    session: Arc<OnceLock<Session>>,
}

impl Sink for Lines {
    fn event(&mut self, event: Event) -> Result<(), Closed> {
        let event = match (event, self.session.get()) {
            (
                Event::Intent {
                    intent,
                    repeat,
                    sources,
                    at,
                },
                Some(session),
            ) => {
                session.press(Press {
                    intent,
                    repeat,
                    sources,
                    at,
                });
                return Ok(());
            }
            (event, _) => event,
        };
        self.out
            .send(Output::Line(encode(&event)))
            .map_err(|_| Closed)
    }
}

fn send(lines: &Sender<Output>, message: &impl Serialize) {
    let _ = lines.send(Output::Line(encode(message)));
}

fn encode(message: &impl Serialize) -> String {
    serde_json::to_string(message).expect("messages always serialize")
}
