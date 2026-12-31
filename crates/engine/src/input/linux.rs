//! Reads controllers from `/dev/input` on the thread that calls [`Reader::run`].
//!
//! Every node is opened non-blocking and waited on with `poll`, so no read ever hangs and a press is
//! handled the moment the kernel has it.

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read};
use std::os::fd::AsRawFd;
use std::os::unix::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use super::codes::*;
use super::core::{Core, Fired, Raw};
use super::discovery::{choose, scan, Pad, Ranges};
use super::session::{Entry, What};
use crate::protocol::{Event, InputState, LastError, LastIntent, PadInfo};
use crate::sys;

/// `struct input_event` on 64-bit Linux: a 16-byte time, then type, code and value.
const EVENT_SIZE: usize = 24;
/// Reads per pad per pass, so one flooding device can't starve the others.
const MAX_READS: usize = 16;
/// A sweep for whatever the directory watch missed, and for changes to Steam's slot file.
const RESCAN_EVERY: u64 = 3000;
/// Looks again after a change: Steam's slot file can be written a little after its pad appears.
const FOLLOW_UPS: [u64; 2] = [250, 1000];
const STATE_EVERY: u64 = 1000;
const AXES: [u16; 10] = [
    ABS_X, ABS_Y, ABS_Z, ABS_RX, ABS_RY, ABS_RZ, ABS_GAS, ABS_BRAKE, ABS_HAT0X, ABS_HAT0Y,
];
/// udev grants access a moment after a pad appears, so only a refusal that lasts this long is news.
const REFUSED_AFTER: u64 = 1000;

pub struct Config {
    pub sysfs: PathBuf,
    pub dev: PathBuf,
    pub steam_slot_file: Option<PathBuf>,
    pub debug: bool,
}

/// Where the reader's output goes. An `Err` means nobody is listening any more and ends the run.
pub trait Sink {
    fn event(&mut self, event: Event) -> Result<(), Closed>;
    /// Raw input, for recordings.
    fn raw(&mut self, _entry: Entry) -> Result<(), Closed> {
        Ok(())
    }
    /// A recording keeps the raw nodes Steam wraps, so the choice between them can be replayed.
    fn wants_every_pad(&self) -> bool {
        false
    }
}

#[derive(Debug)]
pub struct Closed;

struct Open {
    pad: Pad,
    file: File,
}

pub struct Reader<S> {
    config: Config,
    sink: S,
    core: Core,
    open: BTreeMap<String, Open>,
    /// Nodes that would not open: since when, and whether that was logged. Every scan tries again.
    refused: BTreeMap<String, (u64, bool)>,
    /// What is open differs from what was last announced, or may.
    changed: bool,
    last_scan: Option<(Vec<Pad>, String)>,
    state: InputState,
    sent_state: InputState,
    state_sent_at: u64,
    rescans_due: Vec<u64>,
    started: u64,
}

impl<S: Sink> Reader<S> {
    pub fn new(config: Config, sink: S) -> Reader<S> {
        Reader {
            config,
            sink,
            core: Core::default(),
            open: BTreeMap::new(),
            refused: BTreeMap::new(),
            changed: true,
            last_scan: None,
            state: InputState::default(),
            sent_state: InputState::default(),
            state_sent_at: 0,
            rescans_due: Vec::new(),
            started: sys::monotonic_ms(),
        }
    }

    /// Runs until the sink closes.
    pub fn run(mut self) -> Closed {
        loop {
            if let Err(closed) = self.watch_and_read() {
                return closed;
            }
        }
    }

    fn watch_and_read(&mut self) -> Result<(), Closed> {
        let mut watch = match sys::watch_dir(&self.config.dev) {
            Ok(watch) => Some(watch),
            Err(err) => {
                self.fail(format!("cannot watch {}: {err}", self.config.dev.display()))?;
                None
            }
        };
        self.rescan(sys::monotonic_ms())?;
        loop {
            let paths: Vec<String> = self.open.keys().cloned().collect();
            let mut fds: Vec<_> = self
                .open
                .values()
                .map(|open| open.file.as_raw_fd())
                .collect();
            fds.extend(watch.iter().map(|watch| watch.as_raw_fd()));
            let wait = self.next_wake().saturating_sub(sys::monotonic_ms());
            let ready = match sys::wait_readable(&fds, Some(wait)) {
                Ok(ready) => ready,
                Err(err) => {
                    self.fail(format!("poll failed: {err}"))?;
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    vec![true; fds.len()]
                }
            };
            let now = sys::monotonic_ms();
            for (path, _) in paths.iter().zip(&ready).filter(|(_, ready)| **ready) {
                self.read_pad(path, now)?;
            }
            // After the reads: a release that is already waiting must stop a repeat that is due.
            let fired = self.core.tick(now);
            self.emit(fired, now)?;
            if let (Some(watch), Some(true)) = (&mut watch, ready.get(paths.len())) {
                let mut buffer = [0u8; 4096];
                while matches!(watch.read(&mut buffer), Ok(count) if count > 0) {}
                self.rescan_soon(now);
            }
            if self.rescans_due.iter().any(|due| *due <= now) {
                self.rescan(now)?;
            }
            self.send_state(now)?;
        }
    }

    fn next_wake(&self) -> u64 {
        let state = (self.state != self.sent_state).then_some(self.state_sent_at + STATE_EVERY);
        self.rescans_due
            .iter()
            .copied()
            .chain(self.core.next_deadline())
            .chain(state)
            .min()
            .unwrap_or(0)
    }

    fn read_pad(&mut self, path: &str, now: u64) -> Result<(), Closed> {
        let mut buffer = [0u8; EVENT_SIZE * 64];
        for _ in 0..MAX_READS {
            let Some(open) = self.open.get_mut(path) else {
                return Ok(());
            };
            // evdev only ever returns whole events.
            let count = match open.file.read(&mut buffer) {
                Ok(0) => {
                    self.state.stream_ends += 1;
                    return self.lost(path, "ended", now);
                }
                Ok(count) => count,
                Err(err)
                    if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) =>
                {
                    return Ok(())
                }
                Err(err) => {
                    let message = format!("{} ({path}) stopped: {err}", open.pad.name);
                    self.record_error(message);
                    return self.lost(path, "stopped", now);
                }
            };
            for event in buffer[..count].as_chunks::<EVENT_SIZE>().0 {
                self.raw_event(path, decode(event), now)?;
            }
        }
        Ok(())
    }

    fn raw_event(&mut self, path: &str, raw: Raw, now: u64) -> Result<(), Closed> {
        self.state.events_read += 1;
        self.state.last_event_at = Some(unix_ms());
        self.sink
            .raw(self.entry(now, What::Ev(path.to_string(), raw.0, raw.1, raw.2)))?;
        let mut unknown = None;
        let fired = self
            .core
            .event(path, raw, now, &mut |raw| unknown = Some(raw));
        if let (true, Some((kind, code, value))) = (self.config.debug, unknown) {
            self.log(format!(
                "unknown event from {path}: type={kind} code={code:#x} value={value}"
            ))?;
        }
        self.emit(fired, now)
    }

    fn emit(&mut self, fired: Vec<Fired>, now: u64) -> Result<(), Closed> {
        if self.core.stale_releases > self.state.stale_hold_releases {
            self.state.stale_hold_releases = self.core.stale_releases;
            self.log("a pad went silent with something held; let go of it".to_string())?;
        }
        for Fired {
            intent,
            repeat,
            sources,
        } in fired
        {
            self.state.intents_emitted += 1;
            self.state.last_intent = Some(LastIntent {
                intent,
                at: unix_ms(),
            });
            self.sink.event(Event::Intent {
                intent,
                repeat,
                sources,
                at: now,
            })?;
        }
        Ok(())
    }

    /// Unplugged, or broken. The scan that follows opens it again if it is still there.
    fn lost(&mut self, path: &str, how: &str, now: u64) -> Result<(), Closed> {
        self.log(format!("{path} {how}"))?;
        self.sink
            .raw(self.entry(now, What::Gone(path.to_string())))?;
        self.close(path, now)?;
        self.rescan_soon(now);
        Ok(())
    }

    fn close(&mut self, path: &str, now: u64) -> Result<(), Closed> {
        self.open.remove(path);
        self.changed = true;
        self.core.remove(path);
        let fired = self.core.tick(now);
        self.emit(fired, now)
    }

    fn rescan_soon(&mut self, now: u64) {
        self.rescans_due = std::iter::once(now)
            .chain(FOLLOW_UPS.map(|after| now + after))
            .collect();
    }

    fn rescan(&mut self, now: u64) -> Result<(), Closed> {
        self.rescans_due.retain(|due| *due > now);
        if self.rescans_due.is_empty() {
            self.rescans_due.push(now + RESCAN_EVERY);
        }
        self.state.rescans += 1;
        self.state.last_rescan_at = Some(unix_ms());
        let pads = match scan(&self.config.sysfs, &self.config.dev) {
            Ok(pads) => pads,
            Err(err) => {
                return self.fail(format!(
                    "cannot list {}: {err}",
                    self.config.sysfs.display()
                ))
            }
        };
        let slots = self
            .config
            .steam_slot_file
            .as_ref()
            .and_then(|file| fs::read_to_string(file).ok())
            .unwrap_or_default();
        let seen = (pads, slots);
        if self.last_scan.as_ref() != Some(&seen) {
            self.sink.raw(self.entry(
                now,
                What::Scan {
                    pads: seen.0.clone(),
                    steam_slots: seen.1.clone(),
                },
            ))?;
            self.last_scan = Some(seen.clone());
        }
        let wanted = if self.sink.wants_every_pad() {
            seen.0
        } else {
            choose(seen.0, &seen.1)
        };

        self.refused
            .retain(|path, _| wanted.iter().any(|pad| pad.path == *path));
        let unwanted: Vec<String> = self
            .open
            .values()
            .filter(|open| !wanted.contains(&open.pad))
            .map(|open| open.pad.path.clone())
            .collect();
        for path in unwanted {
            self.close(&path, now)?;
        }
        for pad in wanted {
            if !self.open.contains_key(&pad.path) {
                self.open_pad(pad, now)?;
            }
        }
        self.announce()
    }

    fn open_pad(&mut self, pad: Pad, now: u64) -> Result<(), Closed> {
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(&pad.path)
        {
            Ok(file) => file,
            Err(err) => {
                let (since, logged) = self.refused.entry(pad.path.clone()).or_insert((now, false));
                if !*logged && now >= *since + REFUSED_AFTER {
                    *logged = true;
                    self.fail(format!("cannot open {} ({}): {err}", pad.name, pad.path))?;
                }
                return Ok(());
            }
        };
        self.refused.remove(&pad.path);
        let ranges: Ranges = AXES
            .iter()
            .filter_map(|&code| Some((code, sys::axis_range(&file, code)?)))
            .collect();
        self.sink.raw(
            self.entry(
                now,
                What::Open {
                    path: pad.path.clone(),
                    ranges: ranges
                        .iter()
                        .map(|(&code, &(min, max))| (code, min, max))
                        .collect(),
                },
            ),
        )?;
        self.core.add(&pad, ranges);
        self.open.insert(pad.path.clone(), Open { pad, file });
        self.changed = true;
        Ok(())
    }

    /// A pad replugged so fast that the list reads the same is still announced (LOAD-153).
    fn announce(&mut self) -> Result<(), Closed> {
        if !std::mem::take(&mut self.changed) {
            return Ok(());
        }
        let devices: Vec<PadInfo> = self
            .open
            .values()
            .map(|Open { pad, .. }| PadInfo {
                path: pad.path.clone(),
                name: pad.name.clone(),
                vendor: pad.vendor.clone(),
                product: pad.product.clone(),
            })
            .collect();
        self.sink.event(Event::Devices { devices })
    }

    fn send_state(&mut self, now: u64) -> Result<(), Closed> {
        if self.state == self.sent_state || now < self.state_sent_at + STATE_EVERY {
            return Ok(());
        }
        self.sent_state = self.state.clone();
        self.state_sent_at = now;
        self.sink.event(Event::State(self.state.clone()))
    }

    fn entry(&self, now: u64, what: What) -> Entry {
        Entry {
            t: now.saturating_sub(self.started),
            what,
        }
    }

    fn log(&mut self, message: String) -> Result<(), Closed> {
        self.sink.event(Event::Log {
            message: format!("[input] {message}"),
        })
    }

    fn record_error(&mut self, message: String) {
        self.state.errors += 1;
        self.state.last_error = Some(LastError {
            message,
            at: unix_ms(),
        });
    }

    fn fail(&mut self, message: String) -> Result<(), Closed> {
        self.record_error(message.clone());
        self.log(message)
    }
}

fn decode(event: &[u8]) -> Raw {
    let short = |at: usize| u16::from_ne_bytes([event[at], event[at + 1]]);
    (
        short(16),
        short(18),
        i32::from_ne_bytes([event[20], event[21], event[22], event[23]]),
    )
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as u64)
}
