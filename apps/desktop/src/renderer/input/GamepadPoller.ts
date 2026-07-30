import type { NavIntent } from '@shared/types';

const BUTTON_INTENT: Record<number, NavIntent> = {
  0: 'confirm', 1: 'back', 2: 'altAction', 3: 'menu',
  4: 'tabPrev', 5: 'tabNext', 12: 'up', 13: 'down', 14: 'left', 15: 'right',
};
const REPEATABLE = new Set<NavIntent>(['up', 'down', 'left', 'right']);
const INITIAL_DELAY = 400;
const REPEAT_EVERY = 120;
const DEADZONE = 0.5;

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
}

export class GamepadPoller {
  private getGamepads: () => (Gamepad | null)[];
  private now: () => number;
  private subscribers = new Set<(intent: NavIntent) => void>();
  private active = new Map<NavIntent, { last: number; repeating: boolean }>();
  private raf = 0;

  constructor(opts?: { getGamepads?: () => (Gamepad | null)[]; now?: () => number }) {
    this.getGamepads = opts?.getGamepads ?? (() => navigator.getGamepads());
    this.now = opts?.now ?? (() => performance.now());
  }

  subscribe(cb: (intent: NavIntent) => void): () => void {
    this.subscribers.add(cb);
    return () => this.subscribers.delete(cb);
  }
  private emit(i: NavIntent) { this.subscribers.forEach((cb) => cb(i)); }

  private currentIntents(gp: Gamepad): Set<NavIntent> {
    const set = new Set<NavIntent>();
    gp.buttons.forEach((b, idx) => { if (b.pressed && BUTTON_INTENT[idx]) set.add(BUTTON_INTENT[idx]); });
    const [x, y] = gp.axes;
    if (x <= -DEADZONE) set.add('left'); else if (x >= DEADZONE) set.add('right');
    if (y <= -DEADZONE) set.add('up'); else if (y >= DEADZONE) set.add('down');
    return set;
  }

  // Every currently-visible pad, nulls dropped. Steam Input measurements on a Steam Machine
  // showed multiple emulated pads coexisting (`pad 0`, `pad 1`, `pad 2`) with Steam routing the
  // real controller to only ONE of them, and which one shifts across suspend/resume — so there
  // is no "the" pad to pick. Every consumer below must consider all of these, not the first match.
  private visiblePads(): Gamepad[] {
    return this.getGamepads().filter((g): g is Gamepad => g != null);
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
   */
  getStatus(): GamepadPollerStatus {
    const pads = this.visiblePads();
    const gp = this.preferredPad(pads);
    const hasInput = pads.some((p) => this.currentIntents(p).size > 0);
    if (!gp) return { connected: false, padCount: 0, nonStandard: false, hasInput };
    return {
      connected: true,
      padCount: pads.length,
      id: gp.id,
      mapping: gp.mapping,
      nonStandard: gp.mapping !== 'standard',
      hasInput,
    };
  }

  poll(): void {
    const pads = this.visiblePads();
    const t = this.now();
    // Union of every pad's active intents — a button held on ANY pad counts. Steam Input
    // presents several emulated pads simultaneously and only one carries real input at a given
    // moment (confirmed by a 45s device sweep: exactly one pad emitting, all others silent), and
    // which one shifts across suspend/resume. Picking a single pad here was a coin flip; a user
    // may also just be holding whichever of several plugged-in controllers they picked up.
    const pressed = new Set<NavIntent>();
    for (const gp of pads) for (const intent of this.currentIntents(gp)) pressed.add(intent);
    // release: drop intents no longer held by ANY pad
    for (const intent of [...this.active.keys()]) if (!pressed.has(intent)) this.active.delete(intent);
    for (const intent of pressed) {
      const state = this.active.get(intent);
      if (!state) { this.emit(intent); this.active.set(intent, { last: t, repeating: false }); continue; }
      if (!REPEATABLE.has(intent)) continue; // face buttons fire once
      const threshold = state.repeating ? REPEAT_EVERY : INITIAL_DELAY;
      if (t - state.last >= threshold) { this.emit(intent); this.active.set(intent, { last: t, repeating: true }); }
    }
  }

  start(): void { const loop = () => { this.poll(); this.raf = requestAnimationFrame(loop); }; this.raf = requestAnimationFrame(loop); }
  stop(): void { cancelAnimationFrame(this.raf); this.active.clear(); }
}
