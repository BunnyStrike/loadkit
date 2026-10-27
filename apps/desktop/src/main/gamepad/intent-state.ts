// Maps raw evdev events (button codes, d-pad/stick axis values) to NavIntent, and reproduces
// GamepadPoller's press/repeat semantics (src/renderer/input/GamepadPoller.ts) so navigation
// behaves identically whichever source — Chromium's Gamepad API or this evdev reader — actually
// fired.
//
// Deliberately duplicated rather than imported from the renderer: main and renderer are separate
// bundles/processes in this Electron app (no shared runtime module crosses that boundary — see
// how src/main already re-imports ../../shared/types by relative path rather than through a
// renderer-side module). Keep BUTTON_INTENT/REPEATABLE/INITIAL_DELAY/REPEAT_EVERY/DEADZONE here
// in lockstep with GamepadPoller's constants if NavIntent semantics ever change.
import type { NavIntent } from '../../shared/types';
import { EV_KEY, EV_ABS, EV_SYN, SYN_DROPPED, BTN_A, BTN_B, BTN_X, BTN_Y, BTN_START, BTN_TL, BTN_TR, ABS_HAT0X, ABS_HAT0Y, ABS_X, ABS_Y, ABS_Z, ABS_RX, ABS_RY, ABS_RZ } from './codes';
import type { RawInputEvent } from './struct';

// Mirrors GamepadPoller's BUTTON_INTENT map (W3C Standard Gamepad button *indices* there;
// evdev button *codes* here) — same NavIntent meanings, different source vocabulary.
export const BUTTON_INTENT: Partial<Record<number, NavIntent>> = {
  [BTN_A]: 'confirm',
  [BTN_B]: 'back',
  [BTN_X]: 'altAction',
  // Y opens search; Start opens Settings (spec 2026-10-14 §5). Y used to be 'menu'.
  [BTN_Y]: 'search',
  [BTN_START]: 'menu',
  [BTN_TL]: 'tabPrev',
  [BTN_TR]: 'tabNext',
};

export const REPEATABLE = new Set<NavIntent>(['up', 'down', 'left', 'right']);
export const CONTINUOUS = new Set<NavIntent>(['scrollUp', 'scrollDown', 'scrollLeft', 'scrollRight', 'pageUp', 'pageDown']);
export const INITIAL_DELAY = 400;
export const REPEAT_EVERY = 120;

// How long a device may go completely silent while it still has a held intent before
// GamepadReader force-releases that hold (see reader.ts poll()). Exists to bound a specific
// measured-on-hardware failure: a d-pad press arrives, the device then stops yielding ANY events
// (observed: Steam EVIOCGRAB'ing it out from under us, though that root cause is unconfirmed —
// zero errors, eventsRead frozen), the release event for that press never arrives, and
// RepeatEmitter — which only drops an intent when it's no longer in the held set — repeats it
// every REPEAT_EVERY forever. Measured: 1072 extra 'down' intents over 141s with eventsRead
// stuck, i.e. a permanent latch. The stuck direction then steals focus from every other input
// (confirmed operator symptom: "the dpad worked again but A never opened anything").
//
// DO NOT shrink this to something that "feels more responsive." evdev is edge-triggered: a
// genuinely held button/axis produces NO further events for as long as it's held (EV_KEY value 2
// kernel autorepeat exists on SOME devices, but gamepads frequently don't emit it — see the
// comment on DeviceIntentState below — so it cannot be relied on to distinguish "still held" from
// "silent because it's jammed"). "Silent for N ms" is therefore indistinguishable from a
// deliberate hold on nothing but time elapsed, so N must be generous enough that no realistic
// human hold in a launcher UI ever reaches it. 5000ms is ~40 repeats at REPEAT_EVERY — far more
// than anyone holds a direction to navigate a menu — while still bounding what used to be an
// infinite latch. If the user genuinely is still holding, the very next real event
// (RawInputEvent arriving for that device) re-establishes the hold from scratch.
export const STALE_HOLD_MS = 5000;

// Same deadzone concept/threshold as GamepadPoller's DEADZONE (0.5 of a [-1, 1] normalized
// axis), applied here after dividing the raw evdev value by AXIS_MAX.
export const DEADZONE = 0.5;

// Raised threshold applied to a device's stick-axis intents ONLY until that device has produced
// its first button/HAT event (see sawButtonOrHat below); DEADZONE applies from then on.
//
// Why a threshold and not a gate: f44195d1 originally hard-gated ALL stick intents behind a
// button/HAT event to kill a measured launch-burst problem — every Steam Game Mode launch
// produces a burst of ABS stick/gyro jitter on the emulated pad in the first ~1s, values sitting
// at ≤~0.1 of full range (hundreds to low thousands out of ±32767) and only occasionally crossing
// DEADZONE (0.5). But a hard gate also blocks a legitimate first stick push: a new user whose
// first action is the stick sees nothing move until they press a button, which reads as a broken
// controller. A deliberate human push reaches near-full deflection, so a raised threshold (0.8)
// passes every real first push straight through while still rejecting the measured jitter with a
// wide margin (0.8 vs. jitter's ≤0.1, occasionally ~0.55) — no dead spot, same launch-burst
// safety.
export const FIRST_AXIS_ENGAGE = 0.8;

// NOT VERIFIED ON HARDWARE: the signed range xpad-style drivers typically report for ABS_X/
// ABS_Y (Xbox 360 pad emulation) is -32768..32767; AXIS_MAX picks the positive bound so
// value/AXIS_MAX lands in roughly [-1, 1]. Confirm the real range on the target device (`evtest
// /dev/input/eventN` or an EVIOCGABS ioctl) before trusting left-stick navigation — if it's
// wrong, sticks will feel dead or maxed-out well before the physical limit. The d-pad
// (ABS_HAT0X/Y) does NOT depend on this constant: those always report -1/0/1 directly.
export const AXIS_MAX = 32767;
export const TRIGGER_MAX = 255;

export interface DebugLogger {
  (msg: string): void;
}

interface AxisSlot {
  code: number;
  negative: NavIntent;
  positive: NavIntent;
}

// d-pad: value is exactly -1, 0, or 1 — no deadzone needed.
const HAT_AXES: AxisSlot[] = [
  { code: ABS_HAT0X, negative: 'left', positive: 'right' },
  { code: ABS_HAT0Y, negative: 'up', positive: 'down' },
];
// left stick: continuous value, needs AXIS_MAX normalization + DEADZONE.
const STICK_AXES: AxisSlot[] = [
  { code: ABS_X, negative: 'left', positive: 'right' },
  { code: ABS_Y, negative: 'up', positive: 'down' },
  { code: ABS_RX, negative: 'scrollLeft', positive: 'scrollRight' },
  { code: ABS_RY, negative: 'scrollUp', positive: 'scrollDown' },
];

/**
 * Tracks ONE physical device's currently-held NavIntents from a stream of raw evdev events.
 *
 * Buttons are edge-based: EV_KEY value 0 = released, 1 = pressed, 2 = kernel autorepeat (both 1
 * and 2 count as "held" here — our OWN repeat timing in RepeatEmitter is what actually paces
 * repeated intents, so the kernel's autorepeat value is just another "still down" signal).
 *
 * Axes are level-based and tracked per-axis-code, not merged into one "direction" slot: the
 * d-pad (ABS_HAT0X/Y) and left stick (ABS_X/Y) can be held independently, and two axes on the
 * same device (X and Y) must not clobber each other when one goes back to center.
 */
export class DeviceIntentState {
  private buttons = new Set<NavIntent>();
  private axisIntent = new Map<number, NavIntent | null>();
  // Selects which stick-axis threshold applies (see applyAbs's stick branch below): false means
  // this device's stick intents use the raised FIRST_AXIS_ENGAGE threshold, true means the normal
  // DEADZONE applies. False until this device has produced at least one recognized EV_KEY
  // (button) or HAT (ABS_HAT0X/ABS_HAT0Y) event; sticky true afterward — a device that has proven
  // it sends real button/HAT events doesn't need to keep proving it.
  private sawButtonOrHat = false;

  constructor(private opts?: { debug?: boolean; log?: DebugLogger }) {}

  apply(evt: RawInputEvent): void {
    if (evt.type === EV_KEY) return this.applyKey(evt.code, evt.value);
    if (evt.type === EV_ABS) return this.applyAbs(evt.code, evt.value);
    // The kernel discarded queued events, possibly a release: let go of everything rather than repeat an intent that may
    // no longer be held. The next press rebuilds state as normal.
    if (evt.type === EV_SYN && evt.code === SYN_DROPPED) return this.clear();
    // Any other EV_SYN, and anything else: not itself a discrete input change, nothing to update.
  }

  private applyKey(code: number, value: number): void {
    const intent = BUTTON_INTENT[code];
    if (!intent) {
      if (this.opts?.debug) this.opts.log?.(`[gamepad] unrecognised EV_KEY code=0x${code.toString(16)} value=${value}`);
      return;
    }
    this.sawButtonOrHat = true;
    if (value === 0) this.buttons.delete(intent);
    else this.buttons.add(intent);
  }

  private applyAbs(code: number, value: number): void {
    const hat = HAT_AXES.find((a) => a.code === code);
    if (hat) {
      this.sawButtonOrHat = true;
      this.axisIntent.set(code, value < 0 ? hat.negative : value > 0 ? hat.positive : null);
      return;
    }
    if (code === ABS_Z || code === ABS_RZ) {
      this.axisIntent.set(code, value / TRIGGER_MAX >= DEADZONE
        ? (code === ABS_Z ? 'pageUp' : 'pageDown') : null);
      return;
    }
    const stick = STICK_AXES.find((a) => a.code === code);
    if (stick) {
      // Threshold (not gate): left-stick (and, were it ever wired, right-stick ABS_RX/ABS_RY)
      // motion uses the raised FIRST_AXIS_ENGAGE threshold until a real button/HAT event has
      // proven this device is actually being touched, then falls back to the normal DEADZONE.
      // Every Steam Game Mode launch produces a burst of ABS stick/gyro jitter on the emulated
      // pad in the first ~1s (hundreds of near-centre events, occasionally crossing DEADZONE)
      // with no corresponding button/HAT event — that jitter, not a human, was what emitted one
      // spurious directional intent at launch (measured: `intentsEmitted: 1`, `lastIntent:
      // down@launch+2s`) and, before the stale-hold release existed, latched into a
      // 1,073-intent permanent-repeat runaway (see STALE_HOLD_MS above) that produced 0.1.16's
      // misleading diagnostics. A hard gate here would also block a legitimate first stick push
      // (a new user whose first action is the stick sees nothing until they press a button) — see
      // FIRST_AXIS_ENGAGE's comment for why a raised threshold fixes the jitter without that cost.
      // HAT and button intents themselves stay unconditional (see the two branches above), so a
      // d-pad-only session reaches normal DEADZONE with no prior button needed.
      const threshold = this.sawButtonOrHat ? DEADZONE : FIRST_AXIS_ENGAGE;
      const norm = value / AXIS_MAX;
      const dir = norm <= -threshold ? stick.negative : norm >= threshold ? stick.positive : null;
      this.axisIntent.set(code, dir);
      return;
    }
    if (this.opts?.debug) this.opts.log?.(`[gamepad] unrecognised EV_ABS code=0x${code.toString(16)} value=${value}`);
  }

  /** Union of every currently-held button + axis intent on this one device. */
  activeIntents(): Set<NavIntent> {
    const set = new Set(this.buttons);
    for (const intent of this.axisIntent.values()) if (intent) set.add(intent);
    return set;
  }

  /** True if this device currently has ANY held button or axis intent. Cheaper than
   *  `activeIntents().size > 0` (no Set allocation) — used every poll() tick by GamepadReader's
   *  stale-hold guard. */
  hasHeldIntents(): boolean {
    if (this.buttons.size > 0) return true;
    for (const intent of this.axisIntent.values()) if (intent) return true;
    return false;
  }

  /** Force-clears all held button/axis state without a matching release event. Used by
   *  GamepadReader's stale-hold guard (see STALE_HOLD_MS) when a device has gone silent with
   *  something still held — this is what stops the permanent-repeat latch — and on SYN_DROPPED. Not a substitute for
   *  a real release: if the device sends a fresh event afterward, held state simply rebuilds from
   *  that event as normal. */
  clear(): void {
    this.buttons.clear();
    this.axisIntent.clear();
  }
}

/**
 * Turns "what's currently held, across every open device" into discrete NavIntent emissions,
 * with GamepadPoller-matching timing: a newly-active intent fires once immediately; only
 * directional intents (REPEATABLE) auto-repeat, first after INITIAL_DELAY then every
 * REPEAT_EVERY; an intent no longer held by ANY device stops repeating. This is the exact
 * multi-device union GamepadPoller.poll() does over `navigator.getGamepads()`, applied here over
 * evdev device states instead.
 */
export class RepeatEmitter {
  private active = new Map<NavIntent, { last: number; repeating: boolean }>();

  /** Call on every tick with the full union of currently-held intents and the current time.
   *  Returns the intents that should fire THIS tick. */
  tick(pressed: Set<NavIntent>, now: number): NavIntent[] {
    const fire: NavIntent[] = [];
    for (const intent of [...this.active.keys()]) if (!pressed.has(intent)) this.active.delete(intent);
    for (const intent of pressed) {
      const state = this.active.get(intent);
      if (!state) {
        fire.push(intent);
        this.active.set(intent, { last: now, repeating: false });
        continue;
      }
      if (!REPEATABLE.has(intent) && !CONTINUOUS.has(intent)) continue; // face buttons/menu/tabs fire once per press
      const threshold = CONTINUOUS.has(intent) ? REPEAT_EVERY : state.repeating ? REPEAT_EVERY : INITIAL_DELAY;
      if (now - state.last >= threshold) {
        fire.push(intent);
        this.active.set(intent, { last: now, repeating: true });
      }
    }
    return fire;
  }

  reset(): void {
    this.active.clear();
  }
}
