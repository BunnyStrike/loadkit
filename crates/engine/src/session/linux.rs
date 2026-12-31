//! Runs the handoff: watches gamescope with `xprop -spy`, looks at `/proc`, and talks to Steam.
//!
//! Each blocking job has its own thread, so none of them can hold up a press.

use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::fs::{FileTypeExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use super::arbiter::{Act, Arbiter};
use super::focus::{Root, PROPERTIES};
use super::gate::{Checked, Decision, Gate, Look, Processes, GIVE_UP_MS};
use crate::input::intent::NavIntent;
use crate::protocol::{AdoptParams, Event, SessionParams};
use crate::sys;

const RELEASE_URL: &str = "steam://forceinputappid/0";
/// Steam's keyboard left open by a LoadKit that is gone freezes the screen until Guide is pressed (LOAD-162).
const CLOSE_KEYBOARD_URL: &str = "steam://close/keyboard";
/// How long the `steam` command may take to hand a URL over.
const STEAM_COMMAND_MS: u64 = 4000;
/// How long the app may wait to hear whose a press is.
const HELD_ANSWER_MS: u64 = 100;
/// Waits before starting `xprop` again: a few times soon, then rarely, on a display that never answers.
const WATCH_AGAIN: [Duration; 2] = [Duration::from_secs(5), Duration::from_secs(60)];
const SOON_TRIES: u32 = 6;

pub type Emit = Arc<dyn Fn(Event) + Send + Sync>;

/// A running handoff. Dropping it does not end it; the process does.
pub struct Session {
    shared: Arc<Shared>,
    /// Absent when Steam did not start LoadKit: there is then no app id to pin.
    pin: Option<(Sender<Ask>, Arc<Steam>)>,
}

/// What the pin's thread is asked to do.
enum Ask {
    Adopt(AdoptParams),
    App(u32),
    Claim,
    /// Answered once the pin is gone, so the game can be started.
    Launch(Sender<()>),
    LaunchFailed,
}

impl Session {
    pub fn start(params: SessionParams, proc: PathBuf, emit: Emit) -> io::Result<Session> {
        let (looks, wanted) = mpsc::channel();
        let shared = Arc::new(Shared {
            gate: Mutex::new(Presses {
                gate: Gate::new(
                    params.loadkit_pid,
                    params.window_focused,
                    params.runner_running,
                ),
                waiting: Vec::new(),
            }),
            roots: Mutex::new(vec![Root::default(); params.displays.len()]),
            looks,
            emit: emit.clone(),
        });

        let pin = match params.app_id {
            None => None,
            Some(own) => {
                let steam = Arc::new(Steam {
                    home: std::env::var_os("HOME").map(PathBuf::from),
                    closed: Mutex::new(false),
                    emit: emit.clone(),
                });
                let (asks, asked) = mpsc::channel();
                let arbiter = Arbiter::new(own);
                let (link, proc) = (steam.clone(), proc.clone());
                spawn("pin", move || hold_pin(arbiter, own, &asked, &link, &proc))?;
                Some((asks, steam))
            }
        };

        let own = params.app_id;
        let (looker, loadkit_pid) = (shared.clone(), params.loadkit_pid);
        spawn("processes", move || {
            for look in wanted {
                let processes = Processes {
                    game: other_game_running(&proc, own),
                    front_is_child: look
                        .front_pid
                        .is_some_and(|pid| descends_from(&proc, pid, loadkit_pid)),
                };
                looker.with_gate(|presses, now| presses.gate.looked(look.id, processes, now));
            }
        })?;
        for (index, display) in params.displays.into_iter().enumerate() {
            let shared = shared.clone();
            let asks = pin.as_ref().map(|(asks, _)| asks.clone());
            spawn("focus", move || watch(&shared, index, &display, asks))?;
        }
        Ok(Session { shared, pin })
    }

    /// Sends a press on as LoadKit's, or as held back for what is in front of it.
    pub fn press(&self, press: Press) {
        self.shared.with_gate(|presses, now| {
            presses.waiting.push(press);
            presses.gate.check(now)
        });
    }

    /// Whether a press made now belongs to something in front of LoadKit. For presses the app reads itself.
    pub fn held(&self) -> bool {
        let until = sys::monotonic_ms() + HELD_ANSWER_MS;
        loop {
            match self
                .shared
                .with_gate(|presses, now| presses.gate.check(now))
            {
                Some(held) => return held,
                None if sys::monotonic_ms() >= until => return true,
                None => thread::sleep(Duration::from_millis(2)),
            }
        }
    }

    pub fn window_focused(&self, focused: bool) {
        self.shared
            .hold_waiting_if(|gate| gate.window_focused() != focused);
        self.shared
            .with_gate(|presses, now| presses.gate.set_window_focused(focused, now));
    }

    pub fn runner(&self, running: bool) {
        self.shared
            .with_gate(|presses, now| presses.gate.set_runner(running, now));
    }

    pub fn adopt(&self, params: AdoptParams) {
        self.ask(Ask::Adopt(params));
    }

    pub fn claim(&self) {
        self.ask(Ask::Claim);
    }

    pub fn launch_failed(&self) {
        self.ask(Ask::LaunchFailed);
    }

    /// Returns once Steam has been told, or false after a second.
    pub fn launch(&self) -> bool {
        if self.pin.is_none() {
            return true;
        }
        let (done, told) = mpsc::channel();
        self.ask(Ask::Launch(done));
        told.recv_timeout(Duration::from_secs(1)).is_ok()
    }

    /// LoadKit is quitting, or gone: let go of the pin, for good. Only the first call does anything.
    pub fn close(&self) {
        if let Some((_, steam)) = &self.pin {
            steam.close(true);
        }
    }

    /// The desktop app takes over from here: change nothing any more.
    pub fn stop(&self) {
        if let Some((_, steam)) = &self.pin {
            steam.close(false);
        }
    }

    fn ask(&self, ask: Ask) {
        if let Some((asks, _)) = &self.pin {
            let _ = asks.send(ask);
        }
    }
}

/// The gate, and the presses that wait for it to look at the processes.
struct Presses {
    gate: Gate,
    waiting: Vec<Press>,
}

/// A `v1.input.intent`.
pub struct Press {
    pub intent: NavIntent,
    pub repeat: bool,
    pub sources: Vec<String>,
    pub at: u64,
}

struct Shared {
    gate: Mutex<Presses>,
    /// One per display.
    roots: Mutex<Vec<Root>>,
    looks: Sender<Look>,
    emit: Emit,
}

impl Shared {
    /// `None` while the gate is waiting for a look at the processes.
    fn with_gate(&self, act: impl FnOnce(&mut Presses, u64) -> Checked) -> Option<bool> {
        // Everything is sent under the lock, so it keeps its order.
        let mut presses = lock(&self.gate);
        let checked = act(&mut presses, sys::monotonic_ms());
        if let Some(look) = checked.look {
            let _ = self.looks.send(look);
        }
        if let Some(Decision { held, via, why }) = checked.news {
            (self.emit)(Event::Gate { held, via, why });
        }
        if let Some(held) = checked.held {
            self.send_waiting(&mut presses, held);
        }
        checked.held
    }

    /// For when the focus is about to change. Presses still waiting were meant for what had it, which wasn't
    /// LoadKit.
    fn hold_waiting_if(&self, moves: impl FnOnce(&Gate) -> bool) {
        let mut presses = lock(&self.gate);
        if moves(&presses.gate) {
            self.send_waiting(&mut presses, true);
        }
    }

    fn send_waiting(&self, presses: &mut Presses, held: bool) {
        let now = sys::monotonic_ms();
        for Press {
            intent,
            repeat,
            sources,
            at,
        } in presses.waiting.drain(..)
        {
            // One that waited this long would act on whatever is selected by now.
            (self.emit)(if held || now >= at + GIVE_UP_MS {
                Event::Held {
                    intent,
                    sources,
                    at,
                }
            } else {
                Event::Intent {
                    intent,
                    repeat,
                    sources,
                    at,
                }
            });
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// An engine that lives on without one of its threads would look healthy. The shell starts it again.
struct ExitOnPanic;

impl Drop for ExitOnPanic {
    fn drop(&mut self) {
        if thread::panicking() {
            std::process::exit(1);
        }
    }
}

fn spawn(name: &str, run: impl FnOnce() + Send + 'static) -> io::Result<()> {
    thread::Builder::new().name(name.into()).spawn(|| {
        let _guard = ExitOnPanic;
        run();
    })?;
    Ok(())
}

/// Follows one display's root window. Gamescope publishes on its first Xwayland, while LoadKit may draw on
/// another, so every display gets a watch and the first that has an answer counts.
fn watch(shared: &Shared, index: usize, display: &str, asks: Option<Sender<Ask>>) {
    let log = |message: String| {
        (shared.emit)(Event::Log {
            message: format!("[session] {message}"),
        })
    };
    let mut silent = 0;
    loop {
        let mut command = Command::new("xprop");
        command
            .args(["-display", display, "-spy", "-root"])
            .args(PROPERTIES)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        sys::end_with_parent(&mut command);
        let mut child = match command.spawn() {
            Ok(child) => child,
            // Without xprop there is no gamescope to watch, and LoadKit's own window focus decides.
            Err(err) => return log(format!("cannot run xprop: {err}")),
        };
        let out = child.stdout.take().expect("stdout is piped");
        let mut unknown = 0;
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            // xprop never follows a property whose name the display hasn't heard of yet, so with none of them
            // known, only a new xprop would notice gamescope arrive.
            if line.contains("no such atom") {
                unknown += 1;
                if unknown == PROPERTIES.len() {
                    let _ = child.kill();
                }
                continue;
            }
            silent = 0;
            shared.update(&asks, |roots| roots[index].line(&line));
        }
        let _ = child.wait();
        shared.update(&asks, |roots| {
            roots[index] = Root::default();
            true
        });
        thread::sleep(WATCH_AGAIN[usize::from(silent >= SOON_TRIES)]);
        silent = silent.saturating_add(1);
    }
}

impl Shared {
    /// Changes what is known of the displays, and passes on what that means.
    fn update(&self, asks: &Option<Sender<Ask>>, change: impl FnOnce(&mut Vec<Root>) -> bool) {
        // Held until the end, so two displays can't pass their news on in the wrong order.
        let mut roots = lock(&self.roots);
        let app = |roots: &[Root]| roots.iter().find_map(Root::app);
        let was = app(&roots);
        if !change(&mut roots) {
            return;
        }
        let front = roots.iter().find_map(Root::front);
        self.hold_waiting_if(|gate| gate.front() != front);
        self.with_gate(|presses, now| presses.gate.set_front(front, now));
        if let (Some(asks), Some(app)) = (asks, app(&roots).filter(|app| Some(*app) != was)) {
            let _ = asks.send(Ask::App(app));
        }
    }
}

fn hold_pin(mut arbiter: Arbiter, own: u32, asked: &Receiver<Ask>, steam: &Steam, proc: &Path) {
    loop {
        let ask = match arbiter.recheck_at() {
            None => asked.recv().map_err(|_| RecvTimeoutError::Disconnected),
            Some(at) => asked.recv_timeout(Duration::from_millis(
                at.saturating_sub(sys::monotonic_ms()),
            )),
        };
        let claim = |arbiter: &mut Arbiter| {
            let game = other_game_running(proc, Some(own));
            arbiter.claim(sys::monotonic_ms(), game)
        };
        let mut done = None;
        let acts = match ask {
            Ok(Ask::Adopt(app)) => {
                let now = sys::monotonic_ms();
                let launched_at = app.launched_ms_ago.map(|ago| now.saturating_sub(ago));
                arbiter.adopt(app.pinned, launched_at, now)
            }
            Ok(Ask::App(app)) => arbiter.focused_app(app, sys::monotonic_ms()),
            Ok(Ask::Claim) | Err(RecvTimeoutError::Timeout) => claim(&mut arbiter),
            Ok(Ask::Launch(told)) => {
                done = Some(told);
                arbiter.launching(sys::monotonic_ms())
            }
            Ok(Ask::LaunchFailed) => {
                arbiter.launch_failed();
                claim(&mut arbiter)
            }
            Err(RecvTimeoutError::Disconnected) => return,
        };
        for act in acts {
            steam.act(act);
        }
        if let Some(done) = done {
            let _ = done.send(());
        }
    }
}

/// The way to the running Steam client.
struct Steam {
    home: Option<PathBuf>,
    /// Set for good when LoadKit quits. Held while writing, so no pin can follow the last release.
    closed: Mutex<bool>,
    emit: Emit,
}

impl Steam {
    fn act(&self, act: Act) {
        let (app_id, url) = match act {
            Act::Pin(app) => (Some(app), format!("steam://forceinputappid/{app}")),
            Act::Release => (None, RELEASE_URL.to_string()),
        };
        let written = {
            let closed = lock(&self.closed);
            if *closed {
                return;
            }
            self.write(&url)
        };
        // Steam moved or dropped the pipe, or isn't running: the command decides.
        let (via, result) = match written {
            Ok(()) => ("steam-pipe", Ok(())),
            Err(_) => ("steam-cli", steam_command(&url)),
        };
        self.report(app_id, url, via, result);
    }

    fn close(&self, release: bool) {
        let mut closed = lock(&self.closed);
        if std::mem::replace(&mut *closed, true) || !release {
            return;
        }
        // Only the pipe: LoadKit may be gone, and Steam then ends us within moments. The app's release
        // watcher, outside Steam's reach, sends the same through the command.
        let result = self.write(RELEASE_URL);
        let _ = self.write(CLOSE_KEYBOARD_URL);
        self.report(None, RELEASE_URL.to_string(), "steam-pipe", result);
    }

    fn report(&self, app_id: Option<u32>, url: String, via: &'static str, result: io::Result<()>) {
        (self.emit)(Event::SteamInput {
            app_id,
            url,
            via,
            error: result.err().map(|err| err.to_string()),
        });
    }

    /// Hands a URL to Steam through its command pipe, which is where `steam -ifrunning` ends up some 190 ms
    /// later. The pipe is Steam's own and undocumented, so the command stays as the fallback.
    fn write(&self, url: &str) -> io::Result<()> {
        let unusable = |why: &str| io::Error::new(io::ErrorKind::InvalidInput, why);
        let home = self
            .home
            .as_deref()
            .and_then(Path::to_str)
            .filter(|home| !home.contains(['\'', '\r', '\n']))
            .ok_or_else(|| unusable("cannot quote the home directory"))?;
        // Never blocks: with no Steam reading the pipe, the open fails.
        let mut pipe = OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(format!("{home}/.steam/steam.pipe"))?;
        if !pipe.metadata()?.file_type().is_fifo() {
            return Err(unusable("steam.pipe is not a pipe"));
        }
        let line = format!("'{home}/.steam/root/ubuntu12_32/steam' '-ifrunning' '{url}'\n");
        pipe.write_all(line.as_bytes())
    }
}

fn steam_command(url: &str) -> io::Result<()> {
    let mut child = Command::new("steam")
        .args(["-ifrunning", url])
        .stdin(Stdio::null())
        // Ours carries the protocol.
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let until = Instant::now() + Duration::from_millis(STEAM_COMMAND_MS);
    loop {
        match child.try_wait()? {
            Some(status) if status.success() => return Ok(()),
            Some(status) => return Err(io::Error::other(format!("steam: {status}"))),
            None if Instant::now() >= until => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(io::Error::other("steam took too long"));
            }
            None => thread::sleep(Duration::from_millis(20)),
        }
    }
}

/// True while Steam runs a game other than `own`. Steam wraps every game in `reaper SteamLaunch AppId=<n>`.
fn other_game_running(proc: &Path, own: Option<u32>) -> bool {
    let Ok(entries) = fs::read_dir(proc) else {
        return false;
    };
    entries.filter_map(Result::ok).any(|entry| {
        let is_process = entry
            .file_name()
            .to_str()
            .is_some_and(|name| name.bytes().all(|byte| byte.is_ascii_digit()));
        is_process
            && fs::read(entry.path().join("cmdline"))
                .is_ok_and(|line| steam_game(&line).is_some_and(|id| Some(id) != own))
    })
}

/// The app id in a reaper's command line.
fn steam_game(cmdline: &[u8]) -> Option<u32> {
    let mut args = cmdline
        .split(|&byte| byte == 0)
        .filter(|arg| !arg.is_empty())
        .skip_while(|arg| *arg != b"reaper" && !arg.ends_with(b"/reaper"))
        .skip(1);
    if args.next()? != b"SteamLaunch" {
        return None;
    }
    let id = args.find_map(|arg| arg.strip_prefix(b"AppId="))?;
    std::str::from_utf8(id).ok()?.parse().ok()
}

/// A broken chain (an exited parent, so the game was handed to Steam's reaper) reads as not LoadKit's.
fn descends_from(proc: &Path, pid: u32, ancestor: u32) -> bool {
    let mut at = pid;
    for _ in 0..32 {
        let Some(parent) = parent_of(proc, at) else {
            return false;
        };
        if parent == ancestor {
            return true;
        }
        at = parent;
    }
    false
}

fn parent_of(proc: &Path, pid: u32) -> Option<u32> {
    let stat = fs::read_to_string(proc.join(pid.to_string()).join("stat")).ok()?;
    // The command name may itself contain spaces and brackets.
    let (_, rest) = stat.rsplit_once(')')?;
    rest.split_whitespace().nth(1)?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_game_from_a_reapers_command_line() {
        let args = |list: &[&str]| list.join("\0").into_bytes();
        let reaper = "/home/deck/.local/share/Steam/ubuntu12_32/reaper";
        assert_eq!(
            steam_game(&args(&[reaper, "SteamLaunch", "AppId=70", "--", "hl.sh"])),
            Some(70)
        );
        assert_eq!(
            steam_game(&args(&["reaper", "SteamLaunch", "AppId=3219050300", ""])),
            Some(3_219_050_300)
        );
        assert_eq!(steam_game(&args(&["reaper", "AppId=70"])), None);
        assert_eq!(
            steam_game(&args(&["grimreaper", "SteamLaunch", "AppId=70"])),
            None
        );
        assert_eq!(steam_game(b""), None);
    }

    #[test]
    fn follows_a_process_up_to_loadkit() {
        let proc = std::env::temp_dir().join(format!("loadkit-proc-{}", std::process::id()));
        for (pid, parent) in [(300, 200), (200, 100), (100, 1), (400, 1)] {
            let dir = proc.join(pid.to_string());
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("stat"), format!("{pid} (a) b) c) S {parent} 0 0")).unwrap();
        }
        assert!(descends_from(&proc, 300, 100));
        assert!(!descends_from(&proc, 400, 100));
        assert!(!descends_from(&proc, 999, 100));
        fs::remove_dir_all(&proc).unwrap();
    }
}
