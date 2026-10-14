import type { NavIntent } from '@shared/types';

const BUTTON_INTENT: Record<number, NavIntent> = {
  0: 'confirm', 1: 'back', 2: 'altAction', 3: 'search', 9: 'menu',
  4: 'tabPrev', 5: 'tabNext', 12: 'up', 13: 'down', 14: 'left', 15: 'right',
  6: 'pageUp', 7: 'pageDown',
};
const REPEATABLE = new Set<NavIntent>(['up', 'down', 'left', 'right']);
const CONTINUOUS = new Set<NavIntent>(['scrollUp', 'scrollDown', 'scrollLeft', 'scrollRight', 'pageUp', 'pageDown']);
const INITIAL_DELAY = 400;
const REPEAT_EVERY = 120;
const DEADZONE = 0.5;

// Steam Input duplicate-pad suppression, ported from Heroic Games Launcher v2.22.0's shipped
// bundle (deminified out of its installed app.asar, 2026-07-30): when Steam Input is active it
// can expose BOTH the real Valve controller (its Gamepad `id` contains `Vendor: 28de`) and a
// synthetic Xbox-style pad mirroring the same button/axis state on the same input tick. We
// measured exactly this duplication on a Steam Machine (`Microsoft X-Box 360 pad 0/1/2`,
// recreated across suspend/resume). Heroic's heuristic: always trust the Valve pad, and drop any
// non-Valve pad whose `timestamp` lands within 10ms of a Valve pad's `timestamp` — that's the
// signature of "this just mirrored the real device this tick". A non-Valve pad whose timestamp is
// NOT close to any Valve pad's is a genuine separate controller and must still be processed
// (otherwise a plain desktop controller with no Steam Input in the picture would go silent).
const VALVE_VENDOR_MARKER = 'Vendor: 28de';
const TWIN_WINDOW_MS = 10;

export interface GamepadPollerStatus {
  /** True iff at least one gamepad is currently visible to the app (reported by
   *  `navigator.getGamepads()`), regardless of whether it is actually producing input. */
  connected: boolean;
  /** How many non-null gamepads are currently visible. Measured fact that makes this matter:
   *  Steam Input can expose several emulated pads at once (`Microsoft X-Box 360 pad 0/1/2` all
   *  existed simultaneously on the Steam Machine box) and routes real input to only ONE of
   *  them — so "a pad is connected" and "the right pad is connected" are different questions,
   *  and the count is exactly what an operator debugging silence needs to see on screen. */
  padCount: number;
  /** id of a representative pad (preferring a standard-mapped one, else the first found) — kept
   *  for a human-readable single-line status/message. NOT necessarily the pad carrying input;
   *  see `hasInput` for that. */
  id?: string;
  mapping?: string;
  nonStandard: boolean;
  /** True iff, at the instant of this call, ANY currently-visible pad has an active intent (a
   *  mapped button pressed or a stick past DEADZONE). This is the signal that separates "a pad
   *  exists" from "a pad is actually driving the UI" — the exact gap the Steam Machine
   *  measurement exposed: a fresh launch correctly bound the live pad (event257, confirmed via
   *  /proc/<pid>/fd), yet the UI never responded to it. `connected: true, hasInput: false` is
   *  that failure mode; a caller polling this over time (see NoControllerHint) can distinguish
   *  it from "no pad visible at all" (`connected: false`). */
  hasInput: boolean;
  /** True iff the internal rAF poll loop is currently spinning (i.e. at least one gamepad has
   *  been registered via `gamepadconnected` or the initial start() sweep). Optional so existing
   *  callers/fixtures built before this field existed keep typechecking; getStatus() always sets
   *  it explicitly. */
  polling?: boolean;
}

/** Minimal shape GamepadPoller needs to observe connect/disconnect — narrowed so tests can pass a
 *  fake event target and fire synthetic events without a real `window`. Defaults to `window`. */
export interface GamepadEventSource {
  addEventListener(type: 'gamepadconnected' | 'gamepaddisconnected', listener: (e: GamepadEvent) => void): void;
  removeEventListener(type: 'gamepadconnected' | 'gamepaddisconnected', listener: (e: GamepadEvent) => void): void;
}

export class GamepadPoller {
  private getGamepads: () => (Gamepad | null)[];
  private now: () => number;
  private target: GamepadEventSource;
  private subscribers = new Set<(intent: NavIntent) => void>();
  private active = new Map<NavIntent, { last: number; repeating: boolean }>();
  private raf = 0;
  private running = false;
  // Indices we've seen a gamepadconnected event for (or found already-present at start()).
  // Mirrors Heroic's approach: discovery is event-driven, not blind polling.
  private connectedIndices = new Set<number>();

  constructor(opts?: {
    getGamepads?: () => (Gamepad | null)[];
    now?: () => number;
    target?: GamepadEventSource;
  }) {
    this.getGamepads = opts?.getGamepads ?? (() => navigator.getGamepads());
    this.now = opts?.now ?? (() => performance.now());
    this.target = opts?.target ?? (window as unknown as GamepadEventSource);
  }

  subscribe(cb: (intent: NavIntent) => void): () => void {
    this.subscribers.add(cb);
    return () => this.subscribers.delete(cb);
  }
  private emit(i: NavIntent) { this.subscribers.forEach((cb) => cb(i)); }

  private currentIntents(gp: Gamepad): Set<NavIntent> {
    const set = new Set<NavIntent>();
    gp.buttons.forEach((b, idx) => { if (b.pressed && BUTTON_INTENT[idx]) set.add(BUTTON_INTENT[idx]); });
    const [x, y, scrollX, scrollY] = gp.axes;
    if (x <= -DEADZONE) set.add('left'); else if (x >= DEADZONE) set.add('right');
    if (y <= -DEADZONE) set.add('up'); else if (y >= DEADZONE) set.add('down');
    if (scrollX <= -DEADZONE) set.add('scrollLeft'); else if (scrollX >= DEADZONE) set.add('scrollRight');
    if (scrollY <= -DEADZONE) set.add('scrollUp'); else if (scrollY >= DEADZONE) set.add('scrollDown');
    return set;
  }

  // Every currently-visible pad, nulls dropped. Steam Input measurements on a Steam Machine
  // showed multiple emulated pads coexisting (`pad 0`, `pad 1`, `pad 2`) with Steam routing the
  // real controller to only ONE of them, and which one shifts across suspend/resume. Every
  // consumer below must consider all of these, not the first match.
  private visiblePads(): Gamepad[] {
    return this.getGamepads().filter((g): g is Gamepad => g != null);
  }

  private isValvePad(gp: Gamepad): boolean {
    return gp.id.includes(VALVE_VENDOR_MARKER);
  }

  // See the module-level comment above VALVE_VENDOR_MARKER for why this exists and where the
  // 10ms threshold came from (Heroic v2.22.0's shipped bundle).
  private shouldProcess(pads: Gamepad[], gp: Gamepad): boolean {
    if (this.isValvePad(gp)) return true;
    return !pads.some((q) => this.isValvePad(q) && Math.abs(q.timestamp - gp.timestamp) <= TWIN_WINDOW_MS);
  }

  // Prefer a standard-mapped pad for a single human-readable id/mapping, but fall back to the
  // first visible pad rather than reporting nothing. Chromium only sets mapping === 'standard'
  // for pads it recognises and can map onto the Standard Gamepad layout; an unrecognised pad
  // (common on Linux, near-certain for a custom-named uinput device like rigbench-virtual-pad,
  // and for Steam's emulated Xbox pads before Chromium settles on a mapping) reports mapping as
  // ''. This is display-only now — actual input handling in poll() unions every visible pad, so
  // a "wrong" preferred pad here no longer means missed input, only a less informative id/mapping.
  private preferredPad(pads: Gamepad[]): Gamepad | null {
    return pads.find((g) => g.mapping === 'standard') ?? pads[0] ?? null;
  }

  /**
   * Pure read of what the poller currently sees — recomputed on demand from getGamepads(),
   * independent of poll()'s internal repeat-timing state. Safe to call every render; does not
   * emit intents or log, so it's also safe to call from inside the rAF loop if ever needed.
   *
   * Shape choice: `padCount` + a single representative `id`/`mapping`, rather than an array of
   * every pad's id. A caller debugging on-screen (NoControllerHint) needs "how many, and a name
   * to recognise" in one short line; the full array is not shown anywhere and would just be
   * more state to plumb through React for no gain. `hasInput` is reported separately from
   * `connected` because that gap — pad visible, nothing it does moves the UI — is exactly the
   * failure this diagnostic exists to surface (see the field doc on GamepadPollerStatus).
   *
   * Deliberately NOT Valve-deduped: this is a raw visibility report (how many pads Chromium
   * shows us, full stop), which is exactly what makes the Steam duplicate-pad situation visible
   * to an operator. The dedupe in poll()/shouldProcess() is about which pad's BUTTONS drive the
   * UI, a separate question from "what do we see".
   */
  getStatus(): GamepadPollerStatus {
    const pads = this.visiblePads();
    const gp = this.preferredPad(pads);
    const hasInput = pads.some((p) => this.currentIntents(p).size > 0);
    if (!gp) return { connected: false, padCount: 0, nonStandard: false, hasInput, polling: this.running };
    return {
      connected: true,
      padCount: pads.length,
      id: gp.id,
      mapping: gp.mapping,
      nonStandard: gp.mapping !== 'standard',
      hasInput,
      polling: this.running,
    };
  }

  poll(): void {
    const pads = this.visiblePads();
    const t = this.now();
    // Union of every pad's active intents — a button held on ANY pad counts, after dropping any
    // pad that's just a Steam Input twin of a Valve pad (see shouldProcess). Steam Input presents
    // several emulated pads simultaneously and only one carries real input at a given moment
    // (confirmed by a 45s device sweep: exactly one pad emitting, all others silent), and which
    // one shifts across suspend/resume. Picking a single pad here was a coin flip; a user may also
    // just be holding whichever of several plugged-in controllers they picked up.
    const pressed = new Set<NavIntent>();
    for (const gp of pads) {
      if (!this.shouldProcess(pads, gp)) continue;
      for (const intent of this.currentIntents(gp)) pressed.add(intent);
    }
    // release: drop intents no longer held by ANY pad
    for (const intent of [...this.active.keys()]) if (!pressed.has(intent)) this.active.delete(intent);
    for (const intent of pressed) {
      const state = this.active.get(intent);
      if (!state) { this.emit(intent); this.active.set(intent, { last: t, repeating: false }); continue; }
      if (!REPEATABLE.has(intent) && !CONTINUOUS.has(intent)) continue; // face buttons fire once
      const threshold = CONTINUOUS.has(intent) ? REPEAT_EVERY : state.repeating ? REPEAT_EVERY : INITIAL_DELAY;
      if (t - state.last >= threshold) { this.emit(intent); this.active.set(intent, { last: t, repeating: true }); }
    }
  }

  private onConnect = (e: GamepadEvent): void => {
    this.registerPad(e.gamepad.index);
  };

  private onDisconnect = (e: GamepadEvent): void => {
    this.connectedIndices.delete(e.gamepad.index);
    if (this.connectedIndices.size === 0) this.stopLoop();
  };

  private registerPad(index: number): void {
    this.connectedIndices.add(index);
    this.startLoopIfNeeded();
  }

  private startLoopIfNeeded(): void {
    if (this.running) return;
    this.running = true;
    const loop = () => {
      this.poll();
      if (this.running) this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private stopLoop(): void {
    if (!this.running) return;
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.active.clear();
  }

  /**
   * Discovery is event-driven, matching Heroic Games Launcher (v2.22.0, read out of its shipped
   * app.asar): the rAF poll loop starts on `gamepadconnected` and stops once the last pad
   * disconnects, rather than spinning `requestAnimationFrame` unconditionally from mount. That
   * unconditional loop is exactly what we measured doing nothing useful: on the Steam Machine,
   * `navigator.getGamepads()` returned four nulls (`nonNull: 0`) every single frame while the
   * browser process held `/dev/input/event257` open and that device emitted 1.1MB of real input
   * in 45 seconds — forcing document focus and a trusted key event (granting user activation)
   * didn't change that. `gamepadconnected` is the actual Chromium signal that a pad became usable
   * to the page; polling blind never gets there.
   *
   * We additionally sweep visiblePads() once here: `gamepadconnected` only fires on a state
   * transition, so a pad already exposed at the moment this component mounts would otherwise
   * never fire the event we're listening for and the loop would wait forever.
   */
  start(): void {
    this.target.addEventListener('gamepadconnected', this.onConnect);
    this.target.addEventListener('gamepaddisconnected', this.onDisconnect);
    for (const gp of this.visiblePads()) this.registerPad(gp.index);
  }

  stop(): void {
    this.target.removeEventListener('gamepadconnected', this.onConnect);
    this.target.removeEventListener('gamepaddisconnected', this.onDisconnect);
    this.connectedIndices.clear();
    this.stopLoop();
  }
}
