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
  connected: boolean;
  id?: string;
  mapping?: string;
  nonStandard: boolean;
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

  // Prefer a standard-mapped pad, but fall back to the first connected pad rather than
  // discarding it. Chromium only sets mapping === 'standard' for pads it recognises and can
  // map onto the Standard Gamepad layout; an unrecognised pad (common on Linux, near-certain
  // for a custom-named uinput device like rigbench-virtual-pad) reports mapping as ''. The
  // BUTTON_INTENT indices and axes[0]/axes[1] assumptions below are only *guaranteed* correct
  // under the standard mapping, so a non-standard pad may map some buttons wrong — but
  // partially-wrong navigation is strictly better than a launcher that silently ignores the
  // controller entirely, which is what real hardware (Steam Machine, Game Mode) experienced.
  private selectGamepad(): Gamepad | null {
    const pads = this.getGamepads().filter((g): g is Gamepad => g != null);
    return pads.find((g) => g.mapping === 'standard') ?? pads[0] ?? null;
  }

  /**
   * Pure read of what the poller currently sees — recomputed on demand from getGamepads(),
   * independent of poll()'s internal repeat-timing state. Safe to call every render; does not
   * emit intents or log, so it's also safe to call from inside the rAF loop if ever needed.
   */
  getStatus(): GamepadPollerStatus {
    const gp = this.selectGamepad();
    if (!gp) return { connected: false, nonStandard: false };
    return { connected: true, id: gp.id, mapping: gp.mapping, nonStandard: gp.mapping !== 'standard' };
  }

  poll(): void {
    const gp = this.selectGamepad();
    const t = this.now();
    const pressed = gp ? this.currentIntents(gp) : new Set<NavIntent>();
    // release: drop intents no longer held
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
