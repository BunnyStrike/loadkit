//! Drives the real binary the way the desktop app does. Named pipes stand in for `/dev/input` nodes
//! and a plain folder for sysfs, so this runs in CI with no controller.
#![cfg(target_os = "linux")]

use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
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
        fs::create_dir_all(root.join("dev")).unwrap();
        let mut child = Command::new(env!("CARGO_BIN_EXE_loadkit-engine"))
            .arg("serve")
            .arg("--sysfs")
            .arg(root.join("sys"))
            .arg("--dev")
            .arg(root.join("dev"))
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
        assert!(
            self.request(1, "v1.input.start", json!({ "steamSlotFile": slots }))["result"]
                .is_object()
        );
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
        assert!(Command::new("mkfifo")
            .arg(self.node(node))
            .status()
            .unwrap()
            .success());
        // Read and write, so opening does not wait for the engine.
        OpenOptions::new()
            .read(true)
            .write(true)
            .open(self.node(node))
            .unwrap()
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
