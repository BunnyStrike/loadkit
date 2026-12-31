//! Drives the real binary the way the desktop app does. Named pipes stand in for `/dev/input` nodes
//! and plain folders for sysfs and `/proc`. Scripts stand in for `xprop` and `steam`. So this runs in CI
//! with no controller, gamescope or Steam.
#![cfg(target_os = "linux")]

use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const DEADLINE: Duration = Duration::from_secs(10);
const STEAM: (&str, &str) = ("28de", "11ff");
const DUALSENSE: (&str, &str) = ("054c", "0ce6");
const A: u16 = 0x130;

struct Engine {
    child: Child,
    lines: Receiver<Value>,
    root: PathBuf,
}

impl Engine {
    fn start(test: &str) -> Engine {
        let root =
            std::env::temp_dir().join(format!("loadkit-engine-{}-{test}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("sys")).unwrap();
        for dir in ["dev", "proc", "bin", ".steam"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        // `xprop -display :0 -spy ...` prints what the test says gamescope does.
        script(&root, "xprop", r#"exec cat "$HOME/xprop$2""#);
        script(&root, "steam", r#"echo "$@" >> "$HOME/steam.log""#);
        let path = std::env::var("PATH").unwrap();
        let mut child = Command::new(env!("CARGO_BIN_EXE_loadkit-engine"))
            .arg("serve")
            .arg("--sysfs")
            .arg(root.join("sys"))
            .arg("--dev")
            .arg(root.join("dev"))
            .arg("--proc")
            .arg(root.join("proc"))
            .env("HOME", &root)
            .env("PATH", format!("{}:{path}", root.join("bin").display()))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let out = BufReader::new(child.stdout.take().unwrap());
        let (send, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in out.lines().map_while(Result::ok) {
                let _ = send.send(serde_json::from_str(&line).expect("every line is JSON"));
            }
        });
        Engine { child, lines, root }
    }

    fn send(&mut self, line: &str) {
        writeln!(self.child.stdin.as_mut().unwrap(), "{line}").unwrap();
    }

    fn request(&mut self, id: u64, method: &str, params: Value) -> Value {
        self.send(&json!({ "id": id, "method": method, "params": params }).to_string());
        self.wait(|line| line["id"] == id)
    }

    fn start_input(&mut self) {
        let slots = self.root.join("slots");
        // Without waiting for the reply: the first list of pads can come before it.
        let start =
            json!({ "id": 1, "method": "v1.input.start", "params": { "steamSlotFile": slots } });
        self.send(&start.to_string());
    }

    /// The next message that matches; others are passed over.
    fn wait(&self, wanted: impl Fn(&Value) -> bool) -> Value {
        let until = Instant::now() + DEADLINE;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            let line = self
                .lines
                .recv_timeout(left)
                .expect("the engine said nothing that matches in time");
            if wanted(&line) {
                return line;
            }
        }
    }

    fn wait_for_pads(&self, nodes: &[&str]) {
        let paths: Vec<String> = nodes.iter().map(|node| self.node(node)).collect();
        self.wait(|line| {
            line["event"] == "v1.input.devices"
                && line["params"]["devices"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|d| d["path"].as_str().unwrap())
                    .eq(&paths)
        });
    }

    fn next_intent(&self) -> (String, Vec<String>) {
        let params = self.wait(|line| line["event"] == "v1.input.intent")["params"].take();
        let sources = params["sources"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s.as_str().unwrap().to_string())
            .collect();
        (params["intent"].as_str().unwrap().to_string(), sources)
    }

    fn node(&self, node: &str) -> String {
        self.root
            .join("dev")
            .join(node)
            .to_string_lossy()
            .into_owned()
    }

    /// Adds a controller. sysfs comes first, as it does for a real one.
    fn plug(&self, node: &str, (vendor, product): (&str, &str)) -> File {
        let device = self.root.join("sys").join(node).join("device");
        fs::create_dir_all(device.join("id")).unwrap();
        fs::create_dir_all(device.join("capabilities")).unwrap();
        fs::write(device.join("name"), "Test pad\n").unwrap();
        fs::write(device.join("id/vendor"), format!("{vendor}\n")).unwrap();
        fs::write(device.join("id/product"), format!("{product}\n")).unwrap();
        // What a Steam Input virtual pad reports: BTN_SOUTH and friends, two sticks and a hat.
        fs::write(
            device.join("capabilities/key"),
            "7cdb000000000000 0 0 0 0\n",
        )
        .unwrap();
        fs::write(device.join("capabilities/abs"), "3003f\n").unwrap();
        fifo(&self.node(node))
    }

    fn unplug(&self, node: &str, device: File) {
        fs::remove_dir_all(self.root.join("sys").join(node)).unwrap();
        fs::remove_file(self.node(node)).unwrap();
        drop(device);
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// Read and write, so opening does not wait for the other end.
fn fifo(path: &str) -> File {
    assert!(Command::new("mkfifo").arg(path).status().unwrap().success());
    OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .unwrap()
}

fn script(root: &Path, name: &str, body: &str) {
    let path = root.join("bin").join(name);
    fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
}

const LOADKIT: u32 = 3_219_050_300;
const LOADKIT_PID: u32 = 100;
const HALF_LIFE: u32 = 70;
const GAME_PID: u32 = 200;

/// An engine with a session, a controller, and a gamescope and Steam to talk to.
struct Handoff {
    engine: Engine,
    pad: File,
    gamescope: File,
    steam: Receiver<String>,
}

impl Handoff {
    fn start(test: &str) -> Handoff {
        let mut engine = Engine::start(test);
        let at = |name: &str| engine.root.join(name).to_string_lossy().into_owned();
        let gamescope = fifo(&at("xprop:0"));
        let pipe = BufReader::new(fifo(&at(".steam/steam.pipe")));
        let (send, steam) = mpsc::channel();
        std::thread::spawn(move || {
            for line in pipe.lines().map_while(Result::ok) {
                let url = line.rsplit('\'').nth(1).unwrap().to_string();
                let _ = send.send(url);
            }
        });
        let pad = engine.plug("event5", STEAM);
        let session = json!({
            "appId": LOADKIT, "loadkitPid": LOADKIT_PID, "displays": [":0"],
            "windowFocused": true, "runnerRunning": false,
        });
        assert!(engine.request(20, "v1.session.start", session)["result"].is_object());
        engine.start_input();
        engine.wait_for_pads(&["event5"]);
        let mut handoff = Handoff {
            engine,
            pad,
            gamescope,
            steam,
        };
        handoff.front(LOADKIT_PID, LOADKIT);
        handoff.ask("v1.session.claim");
        assert_eq!(handoff.next_url(), pin(LOADKIT));
        handoff
    }

    fn ask(&mut self, method: &str) -> Value {
        let reply = self.engine.request(21, method, json!({}));
        assert!(reply["result"].is_object(), "{method}: {reply}");
        reply["result"].clone()
    }

    fn front(&mut self, pid: u32, app: u32) {
        write!(
            self.gamescope,
            "GAMESCOPE_FOCUSABLE_WINDOWS(CARDINAL) = 1, {LOADKIT}, {LOADKIT_PID}, 2, {HALF_LIFE}, {GAME_PID}\n\
             GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = {}\n\
             GAMESCOPE_FOCUSED_APP(CARDINAL) = {app}\n",
            if pid == GAME_PID { 2 } else { 1 },
        )
        .unwrap();
    }

    fn next_url(&self) -> String {
        self.steam
            .recv_timeout(DEADLINE)
            .expect("Steam was told nothing")
    }

    fn wait_for_gate(&self, held: bool, why: &str) {
        self.engine.wait(|line| {
            line["event"] == "v1.session.gate"
                && line["params"]["held"] == held
                && line["params"]["why"] == why
        });
    }

    /// Steam's wrapper around a running game.
    fn run_game(&self) -> PathBuf {
        let process = self.engine.root.join("proc").join("150");
        fs::create_dir_all(&process).unwrap();
        fs::write(
            process.join("cmdline"),
            format!("/x/reaper\0SteamLaunch\0AppId={HALF_LIFE}\0--\0hl.sh\0"),
        )
        .unwrap();
        process
    }
}

fn pin(app: u32) -> String {
    format!("steam://forceinputappid/{app}")
}

const RELEASE: &str = "steam://forceinputappid/0";
const CLOSE_KEYBOARD: &str = "steam://close/keyboard";

#[test]
fn a_game_gets_the_pad_and_loadkit_gets_it_back() {
    let mut t = Handoff::start("handoff");
    t.ask("v1.session.launch");
    assert_eq!(t.next_url(), RELEASE);
    let game = t.run_game();
    t.front(GAME_PID, HALF_LIFE);
    t.wait_for_gate(true, "gameRunning");
    assert_eq!(t.ask("v1.session.held")["held"], true);
    tap(&mut t.pad, A);
    let held = t.engine.wait(|line| line["params"]["intent"].is_string());
    assert_eq!(held["event"], "v1.input.held");
    assert_eq!(held["params"]["intent"], "confirm");

    // Half-Life's window goes first and its processes take a while (LOAD-159). LoadKit has the presses at
    // once, and Steam's pin as soon as the game is really gone.
    t.front(LOADKIT_PID, LOADKIT);
    t.wait_for_gate(false, "loadkit");
    t.ask("v1.session.claim");
    tap(&mut t.pad, A);
    assert_eq!(t.engine.next_intent().0, "confirm");
    assert!(t.steam.recv_timeout(Duration::from_millis(400)).is_err());
    fs::remove_dir_all(game).unwrap();
    assert_eq!(t.next_url(), pin(LOADKIT));
}

#[test]
fn steams_menu_gets_the_pad_and_gives_it_back() {
    let mut t = Handoff::start("menu");
    t.front(LOADKIT_PID, 769);
    t.wait_for_gate(true, "steamUi");
    assert_eq!(t.next_url(), pin(769));
    t.front(LOADKIT_PID, LOADKIT);
    t.wait_for_gate(false, "loadkit");
    assert_eq!(t.next_url(), pin(LOADKIT));
}

#[test]
fn lets_go_of_the_pad_when_loadkit_dies() {
    let mut t = Handoff::start("killed");
    let killed = Instant::now();
    drop(t.engine.child.stdin.take());
    assert_eq!(t.next_url(), RELEASE);
    assert!(killed.elapsed() < Duration::from_millis(500)); // LOAD-154
    assert_eq!(t.next_url(), CLOSE_KEYBOARD);
}

#[test]
fn lets_go_of_the_pad_when_the_app_stops_listening_first() {
    let mut t = Handoff::start("deaf");
    // Dies with replies on their way, so the engine can find out by writing to it.
    let mut engine = Command::new(env!("CARGO_BIN_EXE_loadkit-engine"))
        .arg("serve")
        .env("HOME", &t.engine.root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    drop(engine.stdout.take());
    let start = json!({ "id": 1, "method": "v1.session.start", "params": {
        "appId": LOADKIT, "loadkitPid": LOADKIT_PID, "displays": [], "windowFocused": true, "runnerRunning": false,
    }});
    let stdin = engine.stdin.as_mut().unwrap();
    writeln!(stdin, "{start}").unwrap();
    assert_eq!(t.next_url(), RELEASE);
    engine.wait().unwrap();
    // The other engine is still at work.
    t.ask("v1.session.held");
}

#[test]
fn takes_over_a_pin_the_app_left() {
    let mut t = Handoff::start("adopt");
    t.ask("v1.session.launch");
    assert_eq!(t.next_url(), RELEASE);
    let pinned = json!({ "pinned": true, "launchedMsAgo": 0 });
    assert!(t.engine.request(30, "v1.session.adopt", pinned)["result"].is_object());
    t.ask("v1.session.claim");
    assert_eq!(t.next_url(), RELEASE);
}

#[test]
fn a_press_waits_to_hear_whose_it_is() {
    let mut t = Handoff::start("waits");
    // A window that is no game's, long enough ago for a game to have started since.
    t.front(GAME_PID, HALF_LIFE);
    t.wait_for_gate(false, "other");
    std::thread::sleep(Duration::from_millis(300));
    tap(&mut t.pad, A);
    assert_eq!(t.engine.next_intent().0, "confirm");
    std::thread::sleep(Duration::from_millis(300));
    t.run_game();
    tap(&mut t.pad, A);
    let press = t.engine.wait(|line| line["params"]["intent"].is_string());
    assert_eq!(press["event"], "v1.input.held");
}

#[test]
fn never_pins_again_after_quitting_or_handing_over() {
    let mut t = Handoff::start("quit");
    t.ask("v1.session.quit");
    assert_eq!(t.next_url(), RELEASE);
    assert_eq!(t.next_url(), CLOSE_KEYBOARD);
    t.front(LOADKIT_PID, 769);
    t.wait_for_gate(true, "steamUi");
    drop(t.engine.child.stdin.take());
    assert!(t.steam.recv_timeout(Duration::from_millis(300)).is_err());

    let mut t = Handoff::start("stop");
    t.ask("v1.session.stop");
    drop(t.engine.child.stdin.take());
    assert!(t.steam.recv_timeout(Duration::from_millis(300)).is_err());
}

#[test]
fn falls_back_to_the_steam_command_and_says_when_that_fails_too() {
    let mut t = Handoff::start("no-pipe");
    fs::remove_file(t.engine.root.join(".steam/steam.pipe")).unwrap();
    let told = |t: &Handoff| {
        t.engine.wait(|line| {
            line["event"] == "v1.session.steamInput" && line["params"]["via"] == "steam-cli"
        })
    };
    t.front(LOADKIT_PID, 769);
    assert_eq!(told(&t)["params"]["error"], Value::Null);
    assert_eq!(
        fs::read_to_string(t.engine.root.join("steam.log")).unwrap(),
        format!("-ifrunning {}\n", pin(769))
    );
    script(&t.engine.root, "steam", "exit 3");
    t.front(LOADKIT_PID, LOADKIT);
    assert!(told(&t)["params"]["error"].is_string());
}

#[test]
fn notices_gamescope_on_a_display_that_did_not_know_it_yet() {
    let mut t = Handoff::start("no-atoms");
    let missing = "GAMESCOPE_FOCUSED_WINDOW:  no such atom on any window.\n".repeat(3);
    t.gamescope.write_all(missing.as_bytes()).unwrap();
    // xprop would sit there for good, so it is started again.
    std::thread::sleep(Duration::from_millis(200));
    t.front(LOADKIT_PID, 769);
    t.wait_for_gate(true, "steamUi");
}

#[test]
fn session_requests_need_a_session() {
    let mut engine = Engine::start("no-session");
    assert_eq!(
        engine.request(1, "v1.session.claim", json!({}))["error"]["code"],
        "not_started"
    );
    assert_eq!(
        engine.request(2, "v1.session.start", json!({}))["error"]["code"],
        "bad_params"
    );
}

fn write_events(device: &mut File, events: &[(u16, u16, i32)]) {
    let mut bytes = Vec::new();
    for (kind, code, value) in events {
        bytes.extend([0; 16]);
        bytes.extend(kind.to_ne_bytes());
        bytes.extend(code.to_ne_bytes());
        bytes.extend(value.to_ne_bytes());
    }
    device.write_all(&bytes).unwrap();
}

fn tap(device: &mut File, button: u16) {
    write_events(
        device,
        &[(1, button, 1), (0, 0, 0), (1, button, 0), (0, 0, 0)],
    );
}

#[test]
fn answers_every_request_once() {
    let mut engine = Engine::start("requests");
    let hello = engine.request(7, "v1.engine.hello", json!({}));
    assert_eq!(
        hello["result"],
        json!({ "protocol": 1, "version": env!("CARGO_PKG_VERSION") })
    );
    assert_eq!(
        engine.request(8, "v1.nope", Value::Null)["error"]["code"],
        "unknown_method"
    );
    assert_eq!(
        engine.request(9, "v1.input.start", json!({ "debug": "yes" }))["error"]["code"],
        "bad_params"
    );
    engine.start_input();
    assert_eq!(
        engine.request(10, "v1.input.start", Value::Null)["error"]["code"],
        "already_started"
    );
    engine.send(r#"{"id":11,"method":3}"#);
    assert_eq!(
        engine.wait(|line| line["id"] == 11)["error"]["code"],
        "bad_request"
    );
    engine.send("not json");
    engine.wait(|line| line["event"] == "v1.engine.log");
}

#[test]
fn a_pad_can_be_plugged_in_unplugged_and_plugged_back_in() {
    let mut engine = Engine::start("hotplug");
    engine.start_input();
    engine.wait_for_pads(&[]);
    for _ in 0..3 {
        let mut pad = engine.plug("event5", STEAM);
        engine.wait_for_pads(&["event5"]);
        tap(&mut pad, A);
        assert_eq!(
            engine.next_intent(),
            ("confirm".to_string(), vec![engine.node("event5")])
        );
        // Unplugged with a direction held (LOAD-153).
        write_events(&mut pad, &[(3, 0x11, 1), (0, 0, 0)]);
        assert_eq!(engine.next_intent().0, "down");
        engine.unplug("event5", pad);
        engine.wait_for_pads(&[]);
    }
}

#[test]
fn a_pad_steam_wraps_is_read_through_steam() {
    let mut engine = Engine::start("wrapped");
    let mut raw = engine.plug("event5", DUALSENSE);
    engine.start_input();
    engine.wait_for_pads(&["event5"]);
    let mut steam = engine.plug("event6", STEAM);
    // Steam's file can come after its pad, with nothing in the device folder to announce it.
    std::thread::sleep(Duration::from_millis(100));
    fs::write(
        engine.root.join("slots"),
        "[slot 0]\nVID=0x054c\nPID=0x0ce6\n",
    )
    .unwrap();
    engine.wait_for_pads(&["event6"]);
    tap(&mut raw, 0x131);
    tap(&mut steam, A);
    assert_eq!(
        engine.next_intent(),
        ("confirm".to_string(), vec![engine.node("event6")])
    );
}

#[test]
fn exits_by_itself_when_the_shell_goes_away() {
    let mut engine = Engine::start("exit");
    let _pad = engine.plug("event5", STEAM);
    engine.start_input();
    engine.wait_for_pads(&["event5"]);
    drop(engine.child.stdin.take());
    let until = Instant::now() + Duration::from_secs(2);
    while engine.child.try_wait().unwrap().is_none() {
        assert!(
            Instant::now() < until,
            "still running with an idle pad open"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn a_replug_too_fast_to_change_the_list_is_still_announced() {
    let mut engine = Engine::start("fast-replug");
    engine.start_input();
    let pad = engine.plug("event5", STEAM);
    engine.wait_for_pads(&["event5"]);
    engine.unplug("event5", pad);
    let mut pad = engine.plug("event5", STEAM);
    engine.wait_for_pads(&["event5"]);
    tap(&mut pad, A);
    assert_eq!(engine.next_intent().0, "confirm");
}

#[test]
fn the_last_reply_gets_out_before_the_engine_ends() {
    for _ in 0..50 {
        let mut engine = Engine::start("last-reply");
        engine.send(r#"{"id":1,"method":"v1.engine.hello"}"#);
        drop(engine.child.stdin.take());
        engine.wait(|line| line["id"] == 1);
    }
}
