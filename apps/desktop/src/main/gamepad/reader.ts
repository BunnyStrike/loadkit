// Orchestrates evdev gamepad reading in the main process: discovers matching devices, opens and
// parses each one, re-enumerates periodically for hotplug, and emits NavIntent with the same
// repeat timing as GamepadPoller. All I/O is injected (see GamepadReaderDeps) so this is
// testable without any real device or filesystem.
import type { NavIntent, GamepadReaderSnapshot } from '../../shared/types';
import { InputEventStreamParser } from './struct';
import { discoverGamepads, type SysfsOps, type DiscoveredDevice } from './discovery';
import { parseSteamPads, withoutWrappedPads } from './steam-pads';
import { DeviceIntentState, RepeatEmitter, STALE_HOLD_MS } from './intent-state';

/** What a caller gets back for one opened device node — deliberately narrow (not "a Node
 *  ReadStream") so tests can supply a fake without touching real fs/streams. */
export interface DeviceHandle {
  onData(cb: (chunk: Buffer) => void): void;
  onError(cb: (err: Error) => void): void;
  /** The device node reached end of file (no more data will ever arrive) without an `error`. A silent
   *  `end` is a real failure mode here, not graceful EOF: evdev device nodes don't naturally
   *  reach EOF while the device exists, so this fires when the device disappears out from under
   *  us in a way that never surfaces as `error` (see GamepadReader's handling, which treats it
   *  exactly like one). */
  onEnd(cb: () => void): void;
  /** The device node was closed. Fires both for an unsolicited close (the device vanished) and
   *  as a side effect of THIS class's own `close()` call during teardown — GamepadReader's handler
   *  guards against reacting to its own teardown (see the `devices.get(...) !== entry` check). */
  onClose(cb: () => void): void;
  close(): void;
}

export interface GamepadReaderDeps {
  /** Only 'linux' ever does anything real — see start(). */
  platform: NodeJS.Platform;
  sysfs: SysfsOps;
  /** Opens one device node. Returns null (does NOT throw) if it couldn't be opened — permissions,
   *  or the device vanished between enumeration and open (a real hotplug race). May also throw;
   *  the reader catches that too. Either way the failure is logged once, not retried in a tight
   *  loop (retried only on the next periodic rescan, a few seconds later). */
  openDevice(devicePath: string): DeviceHandle | null;
  /** The text of Steam's slot file (see steam-pads.ts), or null when there is none. A throw counts as none. */
  readSteamPads?(): string | null;
  now(): number;
  log(msg: string): void;
  debug?: boolean;
  /** How often to re-enumerate for hotplug. Defaults to 3000ms. Exposed for tests that want to
   *  assert the wiring without waiting on a real timer. */
  rescanIntervalMs?: number;
  /** Called after a rescan when the set of open devices differs from the last report, when a node was
   *  closed and opened again since then even under the same path (an unplug and replug between two
   *  rescans), and after the first rescan, whatever it found. Only the test channel listens. A throw is
   *  swallowed. */
  onDevicesChanged?(devices: { path: string; name: string; vendor: string | null; product: string | null }[]): void;
}

interface OpenDevice {
  handle: DeviceHandle;
  parser: InputEventStreamParser;
  state: DeviceIntentState;
  path: string;
  name: string;
  vendor: string | null;
  product: string | null;
  /** When THIS device last produced a raw evdev event (per the injected now()), or null before
   *  its first event. Separate from GamepadReader's global lastEventAt: the stale-hold guard in
   *  poll() needs to know per-device silence, not fleet-wide silence — one live pad must not mask
   *  another device that's gone silent mid-press. */
  lastEventAt: number | null;
}

const DEFAULT_RESCAN_INTERVAL_MS = 3000;

/** `sources` are the device paths (sorted) whose held state produced the intent that tick. Existing
 *  listeners that only take the intent are unaffected. */
export type IntentListener = (intent: NavIntent, sources: readonly string[]) => void;

export class GamepadReader {
  private devices = new Map<string, OpenDevice>();
  // Devices we've already logged an open failure for. Never cleared while the device keeps
  // showing up in enumeration — deliberately: opening is retried every rescan (cheap, and lets a
  // permissions fix take effect without restarting the app), but the log line fires only once so
  // a permanently-unopenable device doesn't spam the log forever.
  private loggedFailures = new Set<string>();
  private emitter = new RepeatEmitter();
  private subscribers = new Set<IntentListener>();
  private rescanTimer: ReturnType<typeof setInterval> | null = null;
  private reportedDevices: string | null = null;
  // A node was opened or dropped since the last report. A pad unplugged and plugged back between two rescans
  // comes back under the same path, so the list alone looks unchanged and nobody would hear it was reopened
  // (LOAD-153: the device suite's crash.replug waited 30 s for a devices event that never came).
  private devicesTouched = false;

  // Observability counters — see GamepadReaderSnapshot in shared/types.ts for what each one
  // discriminates. Deliberately plain numbers/nullable scalars updated in place: no allocation
  // and no logging on the hot paths (handle.onData, poll()) that run per-event/per-tick.
  private eventsRead = 0;
  private intentsEmitted = 0;
  private lastIntent: GamepadReaderSnapshot['lastIntent'] = null;
  private lastEventAt: number | null = null;
  private errorCount = 0;
  private lastError: GamepadReaderSnapshot['lastError'] = null;
  private rescanCount = 0;
  private lastRescanAt: number | null = null;
  // How many times the stale-hold guard (see STALE_HOLD_MS in intent-state.ts) has force-released
  // a device's held intents. Should stay at 0 in normal operation — a nonzero/climbing count on
  // hardware is the evidence that a device really is going silent mid-press (e.g. Steam grabbing
  // it) and that this guard is what stopped the permanent-repeat latch.
  private staleHoldReleases = 0;
  // How many times an open device's stream ended/closed on its own (not via our own close() call
  // during rescan()'s vanish branch or stop()) — see openOne's onEnd/onClose wiring. Distinct from
  // `errorCount`: this is a graceful-looking stream termination with no `error` event at all, which
  // is exactly the failure mode a device silently vanishing without ever erroring would produce.
  private streamEnds = 0;

  constructor(private deps: GamepadReaderDeps) {}

  private recordError(message: string): void {
    this.errorCount++;
    this.lastError = { message, at: this.deps.now() };
  }

  /** Snapshot of everything this reader has observed since it was constructed — see
   *  GamepadReaderSnapshot for field meanings. Cheap: just reads back the counters/last-value
   *  fields already maintained on every event/tick, plus one array build over currently-open
   *  devices (bounded by device count, not event volume). */
  getState(): GamepadReaderSnapshot {
    return {
      devices: Array.from(this.devices.values(), (d) => ({ path: d.path, name: d.name })),
      eventsRead: this.eventsRead,
      intentsEmitted: this.intentsEmitted,
      lastIntent: this.lastIntent,
      lastEventAt: this.lastEventAt,
      errors: this.errorCount,
      lastError: this.lastError,
      rescans: this.rescanCount,
      lastRescanAt: this.lastRescanAt,
      staleHoldReleases: this.staleHoldReleases,
      streamEnds: this.streamEnds,
    };
  }

  steamPadOpen(): boolean {
    for (const d of this.devices.values()) if (d.vendor === '28de' && d.product === '11ff') return true;
    return false;
  }

  subscribe(cb: IntentListener): () => void {
    this.subscribers.add(cb);
    return () => this.subscribers.delete(cb);
  }

  private emit(intent: NavIntent, sources: string[]): void {
    this.subscribers.forEach((cb) => cb(intent, sources));
  }

  /** No-op on macOS/Windows: evdev is Linux-only, and this must never throw or log there — the
   *  renderer's GamepadPoller (Chromium's Gamepad API) is the only input source on those
   *  platforms, unaffected by anything in this class not running. */
  start(): void {
    if (this.deps.platform !== 'linux') return;
    this.rescan();
    const interval = this.deps.rescanIntervalMs ?? DEFAULT_RESCAN_INTERVAL_MS;
    this.rescanTimer = setInterval(() => this.rescan(), interval);
  }

  stop(): void {
    if (this.rescanTimer) {
      clearInterval(this.rescanTimer);
      this.rescanTimer = null;
    }
    for (const dev of this.devices.values()) this.closeQuietly(dev);
    this.devices.clear();
    this.loggedFailures.clear();
    this.emitter.reset();
  }

  /**
   * Re-enumerates sysfs and reconciles: opens newly-appeared gamepad devices, closes vanished
   * ones. Public (not just an internal timer callback) so tests can drive hotplug deterministically
   * without fake timers.
   *
   * This is not optional — Steam recreates its emulated pads across app launches AND every
   * suspend/resume. Without re-enumeration the reader would keep polling a device fd that Steam
   * has already torn down, exactly the failure this module exists to route around.
   */
  rescan(): void {
    this.rescanCount++;
    this.lastRescanAt = this.deps.now();
    let found: DiscoveredDevice[];
    try {
      found = withoutWrappedPads(discoverGamepads(this.deps.sysfs), this.steamPads());
    } catch (err) {
      const message = `[gamepad] sysfs enumeration failed: ${String(err)}`;
      this.deps.log(message);
      this.recordError(message);
      return;
    }
    const seen = new Set(found.map((d) => d.eventName));
    for (const [eventName, dev] of this.devices) {
      if (seen.has(eventName)) continue;
      this.closeQuietly(dev);
      this.devices.delete(eventName);
      this.devicesTouched = true;
      this.loggedFailures.delete(eventName); // gone; a future reappearance can log again
    }
    for (const dev of found) {
      if (this.devices.has(dev.eventName)) continue;
      this.openOne(dev);
    }
    this.reportDevices();
  }

  private steamPads(): Set<string> {
    try {
      return parseSteamPads(this.deps.readSteamPads?.() ?? '');
    } catch {
      return new Set();
    }
  }

  private reportDevices(): void {
    const onChanged = this.deps.onDevicesChanged;
    if (!onChanged) return;
    const devices = Array.from(this.devices.values(), (d) => ({ path: d.path, name: d.name, vendor: d.vendor, product: d.product }));
    const key = JSON.stringify(devices);
    if (key === this.reportedDevices && !this.devicesTouched) return;
    this.reportedDevices = key;
    this.devicesTouched = false;
    try {
      onChanged(devices);
    } catch {
      // an observer must never break rescanning
    }
  }

  private openOne(dev: DiscoveredDevice): void {
    let handle: DeviceHandle | null;
    try {
      handle = this.deps.openDevice(dev.devicePath);
    } catch (err) {
      this.logOpenFailureOnce(dev, err);
      return;
    }
    if (!handle) {
      this.logOpenFailureOnce(dev);
      return;
    }

    const entry: OpenDevice = {
      handle,
      parser: new InputEventStreamParser(),
      state: new DeviceIntentState({ debug: this.deps.debug, log: this.deps.log }),
      path: dev.devicePath,
      name: dev.name,
      vendor: dev.vendor,
      product: dev.product,
      lastEventAt: null,
    };
    handle.onData((chunk) => {
      let events;
      try {
        events = entry.parser.feed(chunk);
      } catch (err) {
        const message = `[gamepad] ${dev.name} (${dev.eventName}) parse error: ${String(err)}`;
        this.deps.log(message);
        this.recordError(message);
        return;
      }
      for (const evt of events) {
        this.eventsRead++;
        const now = this.deps.now();
        this.lastEventAt = now;
        entry.lastEventAt = now; // per-device — see the stale-hold guard in poll()
        entry.state.apply(evt);
      }
    });
    handle.onError((err) => {
      this.logOpenFailureOnce(dev, err);
      this.closeQuietly(entry);
      this.devices.delete(dev.eventName);
      this.devicesTouched = true;
      // Matches rescan()'s vanish branch: gone means a future reappearance under the same
      // eventName is a NEW occurrence and must be able to log again, not stay permanently
      // silenced by a failure logged for a device that no longer exists.
      this.loggedFailures.delete(dev.eventName);
    });
    // A stream ending/closing with no `error` at all is the same practical failure — the device
    // is gone and must be dropped so the next rescan can reopen it. Guarded on `this.devices.get
    // (dev.eventName) === entry` so this never reacts to OUR OWN closeQuietly() calls (rescan's
    // vanish branch, stop()) — those already delete the entry from `this.devices` first, so by the
    // time (or if) the resulting `close` event fires, the identity check fails and this is a no-op.
    const onStreamTerminated = (): void => {
      if (this.devices.get(dev.eventName) !== entry) return;
      this.streamEnds++;
      this.deps.log(`[gamepad] ${dev.name} (${dev.eventName}) stream ended — will retry next rescan`);
      this.closeQuietly(entry);
      this.devices.delete(dev.eventName);
      this.devicesTouched = true;
      this.loggedFailures.delete(dev.eventName);
    };
    handle.onEnd(onStreamTerminated);
    handle.onClose(onStreamTerminated);
    this.devices.set(dev.eventName, entry);
    this.devicesTouched = true;
  }

  private logOpenFailureOnce(dev: DiscoveredDevice, err?: unknown): void {
    if (this.loggedFailures.has(dev.eventName)) return;
    this.loggedFailures.add(dev.eventName);
    const suffix = err !== undefined ? `: ${String(err)}` : '';
    const message = `[gamepad] could not open ${dev.name} (${dev.eventName})${suffix} — skipping`;
    this.deps.log(message);
    // Deliberately follows the same once-per-device dedup as the log line above, not once per
    // rescan attempt — this counter reflects distinct observed failures, not retry noise.
    this.recordError(message);
  }

  /**
   * The stale-hold guard: a device with a held intent that has produced NO raw evdev event for
   * STALE_HOLD_MS gets its held state force-cleared. See STALE_HOLD_MS's doc comment in
   * intent-state.ts for the full mechanism and why this threshold — 5s, not a "responsive"
   * couple hundred ms — is deliberate (evdev is edge-triggered; a real hold looks identical to a
   * jammed device until the timeout).
   *
   * Naturally fires at most once per occurrence: clearing the held state makes
   * `hasHeldIntents()` false, so this condition cannot fire again for the same device until a
   * fresh event repopulates it (which also refreshes `lastEventAt`, restarting the clock).
   */
  private releaseIfStale(dev: OpenDevice, now: number): void {
    if (!dev.state.hasHeldIntents()) return;
    if (dev.lastEventAt === null || now - dev.lastEventAt < STALE_HOLD_MS) return;
    dev.state.clear();
    this.staleHoldReleases++;
    this.deps.log(
      `[gamepad] ${dev.name} (${dev.path}) silent for ${STALE_HOLD_MS}ms with a held intent — releasing to stop a permanent repeat`,
    );
  }

  private closeQuietly(dev: OpenDevice): void {
    try {
      dev.handle.close();
    } catch {
      // already gone — nothing to clean up
    }
  }

  /**
   * Advances the repeat/emit scheduler: unions every open device's currently-held intents and
   * emits whatever should fire this tick (new presses + due repeats). Call this periodically
   * (see gamepad/index.ts's POLL_INTERVAL_MS) — device state itself updates as data arrives via
   * openDevice's onData callback, independent of this tick.
   */
  poll(): void {
    const now = this.deps.now();
    for (const dev of this.devices.values()) this.releaseIfStale(dev, now);
    const pressed = new Set<NavIntent>();
    for (const dev of this.devices.values()) for (const intent of dev.state.activeIntents()) pressed.add(intent);
    for (const intent of this.emitter.tick(pressed, now)) {
      this.intentsEmitted++;
      this.lastIntent = { intent, at: now };
      // Every open device holding this intent right now: one press seen on two nodes (a fake pad and the
      // virtual pad Steam wraps it in) is still ONE intent, and this is how the observer tells.
      const sources: string[] = [];
      for (const dev of this.devices.values()) if (dev.state.activeIntents().has(intent)) sources.push(dev.path);
      this.emit(intent, sources.sort());
    }
  }
}
