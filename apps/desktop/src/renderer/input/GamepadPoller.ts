import type { NavIntent } from '@shared/types';

const BUTTON_INTENT: Record<number, NavIntent> = {
  0: 'confirm', 1: 'back', 2: 'altAction', 3: 'menu',
  4: 'tabPrev', 5: 'tabNext', 12: 'up', 13: 'down', 14: 'left', 15: 'right',
};
const REPEATABLE = new Set<NavIntent>(['up', 'down', 'left', 'right']);
const INITIAL_DELAY = 400;
const REPEAT_EVERY = 120;
const DEADZONE = 0.5;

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

  poll(): void {
    const gp = this.getGamepads().find((g): g is Gamepad => g != null && g.mapping === 'standard');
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
