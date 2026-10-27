import { describe, it, expect, vi } from 'vitest';
import { DeviceIntentState, RepeatEmitter, INITIAL_DELAY, REPEAT_EVERY, AXIS_MAX, FIRST_AXIS_ENGAGE, TRIGGER_MAX } from './intent-state';
import { EV_KEY, EV_ABS, EV_SYN, SYN_DROPPED, BTN_A, BTN_B, BTN_X, BTN_Y, BTN_START, BTN_TL, BTN_TR, ABS_HAT0X, ABS_HAT0Y, ABS_X, ABS_Y, ABS_Z, ABS_RX, ABS_RY, ABS_RZ } from './codes';
import type { RawInputEvent } from './struct';

function key(code: number, value: number): RawInputEvent {
  return { tvSec: 0, tvUsec: 0, type: EV_KEY, code, value };
}
function abs(code: number, value: number): RawInputEvent {
  return { tvSec: 0, tvUsec: 0, type: EV_ABS, code, value };
}

describe('DeviceIntentState — buttons', () => {
  const cases: [number, string][] = [
    [BTN_A, 'confirm'],
    [BTN_B, 'back'],
    [BTN_X, 'altAction'],
    [BTN_Y, 'search'],
    [BTN_START, 'menu'],
    [BTN_TL, 'tabPrev'],
    [BTN_TR, 'tabNext'],
  ];
  it.each(cases)('maps button code %d to intent %s on press', (code, intent) => {
    const state = new DeviceIntentState();
    state.apply(key(code, 1));
    expect(state.activeIntents()).toEqual(new Set([intent]));
  });

  it('clears the intent on release (value 0)', () => {
    const state = new DeviceIntentState();
    state.apply(key(BTN_A, 1));
    state.apply(key(BTN_A, 0));
    expect(state.activeIntents().size).toBe(0);
  });

  it('lets go of everything held when the kernel reports it dropped events (SYN_DROPPED)', () => {
    // On overflow the kernel discards the queued events, possibly a release: without this the intent would repeat until the stale-hold guard.
    const state = new DeviceIntentState();
    state.apply(key(BTN_A, 1));
    state.apply(abs(ABS_HAT0Y, 1));
    state.apply({ tvSec: 0, tvUsec: 0, type: EV_SYN, code: SYN_DROPPED, value: 0 });
    expect(state.activeIntents().size).toBe(0);
    state.apply({ tvSec: 0, tvUsec: 0, type: EV_SYN, code: 0, value: 0 });
    state.apply(key(BTN_A, 1));
    expect(state.activeIntents()).toEqual(new Set(['confirm']));
  });

  it('treats kernel autorepeat (value 2) as still held', () => {
    const state = new DeviceIntentState();
    state.apply(key(BTN_A, 1));
    state.apply(key(BTN_A, 2));
    expect(state.activeIntents()).toEqual(new Set(['confirm']));
  });
});

describe('DeviceIntentState — d-pad (ABS_HAT0X/Y)', () => {
  it('maps each axis value to its directional intent', () => {
    const left = new DeviceIntentState();
    left.apply(abs(ABS_HAT0X, -1));
    expect(left.activeIntents()).toEqual(new Set(['left']));

    const right = new DeviceIntentState();
    right.apply(abs(ABS_HAT0X, 1));
    expect(right.activeIntents()).toEqual(new Set(['right']));

    const up = new DeviceIntentState();
    up.apply(abs(ABS_HAT0Y, -1));
    expect(up.activeIntents()).toEqual(new Set(['up']));

    const down = new DeviceIntentState();
    down.apply(abs(ABS_HAT0Y, 1));
    expect(down.activeIntents()).toEqual(new Set(['down']));
  });

  it('returns to neutral (no intent) at value 0, without touching the other axis', () => {
    const state = new DeviceIntentState();
    state.apply(abs(ABS_HAT0X, -1));
    state.apply(abs(ABS_HAT0Y, 1));
    expect(state.activeIntents()).toEqual(new Set(['left', 'down']));
    state.apply(abs(ABS_HAT0X, 0));
    expect(state.activeIntents()).toEqual(new Set(['down']));
  });
});

// A real button/HAT event is what switches a device from FIRST_AXIS_ENGAGE over to the normal
// DEADZONE (see the "first-axis-engage threshold" suite below) — every test in THIS suite sends
// one first so it is exercising the deadzone math, not the first-engage threshold. See that
// suite for pre-button/HAT coverage.
function unlocked(): DeviceIntentState {
  const state = new DeviceIntentState();
  state.apply(key(BTN_A, 1));
  state.apply(key(BTN_A, 0)); // released — 'confirm' must not linger into activeIntents() below
  return state;
}

describe('DeviceIntentState — left stick deadzone (ABS_X/Y), once unlocked by a button/HAT event', () => {
  const threshold = Math.round(AXIS_MAX * 0.5);

  it('produces no intent inside the deadzone', () => {
    const state = unlocked();
    state.apply(abs(ABS_X, threshold - 1000));
    expect(state.activeIntents().size).toBe(0);
  });

  it('produces a directional intent once past the deadzone', () => {
    const right = unlocked();
    right.apply(abs(ABS_X, threshold));
    expect(right.activeIntents()).toEqual(new Set(['right']));

    const left = unlocked();
    left.apply(abs(ABS_X, -threshold));
    expect(left.activeIntents()).toEqual(new Set(['left']));

    const down = unlocked();
    down.apply(abs(ABS_Y, threshold));
    expect(down.activeIntents()).toEqual(new Set(['down']));

    const up = unlocked();
    up.apply(abs(ABS_Y, -threshold));
    expect(up.activeIntents()).toEqual(new Set(['up']));
  });

  it('tracks X and Y independently (diagonal hold)', () => {
    const state = unlocked();
    state.apply(abs(ABS_X, threshold));
    state.apply(abs(ABS_Y, -threshold));
    expect(state.activeIntents()).toEqual(new Set(['right', 'up']));
  });
});

describe('DeviceIntentState — controller scrolling', () => {
  it('maps right-stick axes with the existing deadzone', () => {
    const state = unlocked();
    state.apply(abs(ABS_RX, -Math.round(AXIS_MAX * 0.6)));
    state.apply(abs(ABS_RY, Math.round(AXIS_MAX * 0.6)));
    expect(state.activeIntents()).toEqual(new Set(['scrollLeft', 'scrollDown']));
  });

  it('maps xpad trigger ranges to page intents and releases below halfway', () => {
    const state = new DeviceIntentState();
    state.apply(abs(ABS_Z, Math.ceil(TRIGGER_MAX * 0.5)));
    state.apply(abs(ABS_RZ, TRIGGER_MAX));
    expect(state.activeIntents()).toEqual(new Set(['pageUp', 'pageDown']));
    state.apply(abs(ABS_Z, 0));
    state.apply(abs(ABS_RZ, 0));
    expect(state.activeIntents()).toEqual(new Set());
  });
});

// Regression coverage for the 0.1.18 hardware finding: every Game Mode launch produces a burst of
// ABS stick/gyro jitter on the emulated pad in the first ~1s, occasionally crossing DEADZONE, with
// no button/HAT event anywhere near it — that jitter alone (not a human) emitted a spurious
// directional intent at launch and, pre-STALE_HOLD_MS, could latch into a permanent-repeat
// runaway. A hard gate behind button/HAT (the original f44195d1 fix) killed that burst but also
// blocked a legitimate first stick push — a new user whose first action is the stick sees nothing
// until they press a button, which reads as a broken controller (review finding, hint-evdev
// round 2). This suite covers the FIRST_AXIS_ENGAGE threshold that replaced the gate: it must
// still reject the measured jitter, but must NOT block a deliberate first push.
describe('DeviceIntentState — first-axis-engage threshold before a real button/HAT event', () => {
  const threshold = Math.round(AXIS_MAX * 0.5);
  const jitter = Math.round(AXIS_MAX * 0.1); // measured launch-burst ceiling: ≤~0.1 of full range
  const jitterExcursion = Math.round(AXIS_MAX * 0.55); // measured: "only occasionally" crosses 0.5
  const firstPush = Math.round(AXIS_MAX * 0.95); // measured: a deliberate push reaches near-full deflection

  it('a fresh device fed ONLY measured jitter (≤0.1, plus one 0.55 excursion) emits no intents', () => {
    const state = new DeviceIntentState();
    for (let i = 0; i < 20; i++) state.apply(abs(ABS_X, i % 2 === 0 ? jitter : -jitter));
    state.apply(abs(ABS_Y, jitterExcursion)); // crosses old 0.5 DEADZONE but not FIRST_AXIS_ENGAGE
    expect(state.activeIntents().size).toBe(0);
  });

  it('the pre-button/HAT threshold is exactly FIRST_AXIS_ENGAGE, not DEADZONE', () => {
    const below = new DeviceIntentState();
    below.apply(abs(ABS_X, Math.round(AXIS_MAX * FIRST_AXIS_ENGAGE) - 1));
    expect(below.activeIntents().size).toBe(0);

    const atOrAbove = new DeviceIntentState();
    atOrAbove.apply(abs(ABS_X, Math.round(AXIS_MAX * FIRST_AXIS_ENGAGE)));
    expect(atOrAbove.activeIntents()).toEqual(new Set(['right']));
  });

  it('a deliberate first push (0.95), before any button/HAT, emits a directional intent — the regression this round fixes', () => {
    const state = new DeviceIntentState();
    state.apply(abs(ABS_X, firstPush));
    expect(state.activeIntents()).toEqual(new Set(['right']));
  });

  it('after one BTN_SOUTH (BTN_A) press, a 0.6 deflection emits — normal deadzone restored', () => {
    const state = new DeviceIntentState();
    state.apply(key(BTN_A, 1));
    state.apply(key(BTN_A, 0));
    state.apply(abs(ABS_X, Math.round(AXIS_MAX * 0.6)));
    expect(state.activeIntents()).toEqual(new Set(['right']));
  });

  it('a HAT (d-pad) event alone switches the device to normal deadzone, with no button ever pressed', () => {
    const state = new DeviceIntentState();
    state.apply(abs(ABS_HAT0X, 1));
    state.apply(abs(ABS_HAT0X, 0)); // back to neutral — HAT intent itself must not linger
    state.apply(abs(ABS_Y, threshold));
    expect(state.activeIntents()).toEqual(new Set(['down']));
  });

  it('HAT-derived and button-derived intents stay unconditional — never subject to any axis threshold', () => {
    const hat = new DeviceIntentState();
    hat.apply(abs(ABS_HAT0X, -1));
    expect(hat.activeIntents()).toEqual(new Set(['left']));

    const button = new DeviceIntentState();
    button.apply(key(BTN_A, 1));
    expect(button.activeIntents()).toEqual(new Set(['confirm']));
  });

  it('the switch to normal deadzone is sticky — later stick jitter still emits after the button/HAT is long released', () => {
    const state = new DeviceIntentState();
    state.apply(key(BTN_A, 1));
    state.apply(key(BTN_A, 0));
    for (let i = 0; i < 50; i++) state.apply(abs(ABS_X, i % 2 === 0 ? threshold - 2000 : threshold - 1500));
    state.apply(abs(ABS_X, threshold));
    expect(state.activeIntents()).toEqual(new Set(['right']));
  });
});

describe('DeviceIntentState — unrecognised codes', () => {
  it('ignores an unrecognised EV_KEY code without throwing', () => {
    const state = new DeviceIntentState();
    expect(() => state.apply(key(0x9999, 1))).not.toThrow();
    expect(state.activeIntents().size).toBe(0);
  });

  it('ignores an unrecognised EV_ABS code without throwing', () => {
    const state = new DeviceIntentState();
    expect(() => state.apply(abs(0x9999, 12345))).not.toThrow();
    expect(state.activeIntents().size).toBe(0);
  });

  it('logs unrecognised codes when debug is enabled, and stays silent when it is not', () => {
    const log = vi.fn();
    const quiet = new DeviceIntentState();
    quiet.apply(key(0x9999, 1));
    expect(log).not.toHaveBeenCalled();

    const debugState = new DeviceIntentState({ debug: true, log });
    debugState.apply(key(0x9999, 1));
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/unrecognised EV_KEY code=0x9999/);
  });
});

describe('RepeatEmitter — timing matches GamepadPoller semantics', () => {
  it('fires a directional intent once immediately, then only after INITIAL_DELAY, then every REPEAT_EVERY', () => {
    const emitter = new RepeatEmitter();
    let t = 0;

    expect(emitter.tick(new Set(['right']), t)).toEqual(['right']);

    t += INITIAL_DELAY - 1;
    expect(emitter.tick(new Set(['right']), t)).toEqual([]); // not yet due

    t += 1; // exactly INITIAL_DELAY since first fire
    expect(emitter.tick(new Set(['right']), t)).toEqual(['right']);

    t += REPEAT_EVERY - 1;
    expect(emitter.tick(new Set(['right']), t)).toEqual([]); // not yet due for the tighter repeat

    t += 1; // exactly REPEAT_EVERY since the previous repeat
    expect(emitter.tick(new Set(['right']), t)).toEqual(['right']);
  });

  it('fires a non-repeatable intent (e.g. confirm) once per press, never again while held', () => {
    const emitter = new RepeatEmitter();
    expect(emitter.tick(new Set(['confirm']), 0)).toEqual(['confirm']);
    expect(emitter.tick(new Set(['confirm']), 1000)).toEqual([]);
    expect(emitter.tick(new Set(['confirm']), 5000)).toEqual([]);
  });

  it('stops repeating once the intent is no longer held, and can fire it again fresh later', () => {
    const emitter = new RepeatEmitter();
    expect(emitter.tick(new Set(['up']), 0)).toEqual(['up']);
    expect(emitter.tick(new Set(), 50)).toEqual([]); // released before repeat kicks in
    expect(emitter.tick(new Set(['up']), 100)).toEqual(['up']); // fresh press, fires immediately again
  });

  it('repeats held scrolling without the directional initial delay', () => {
    const emitter = new RepeatEmitter();
    expect(emitter.tick(new Set(['scrollDown']), 0)).toEqual(['scrollDown']);
    expect(emitter.tick(new Set(['scrollDown']), REPEAT_EVERY - 1)).toEqual([]);
    expect(emitter.tick(new Set(['scrollDown']), REPEAT_EVERY)).toEqual(['scrollDown']);
  });
});
