import { describe, it, expect, vi } from 'vitest';
import { GamepadPoller, type GamepadEventSource } from './GamepadPoller';
import type { NavIntent } from '@shared/types';

function pad(
  buttons: number[],
  axes: number[] = [0, 0, 0, 0],
  opts?: { mapping?: string; id?: string; index?: number; timestamp?: number },
): Gamepad {
  return { buttons: buttons.map((v) => ({ pressed: v === 1, value: v })),
    axes, mapping: opts?.mapping ?? 'standard', id: opts?.id ?? 'Xbox', connected: true,
    index: opts?.index ?? 0, timestamp: opts?.timestamp ?? 0,
    hapticActuators: [], vibrationActuator: null } as unknown as Gamepad;
}

// A fake requestAnimationFrame/cancelAnimationFrame pair that queues callbacks instead of
// scheduling them against a real clock, so tests can deterministically assert "is the loop
// currently queued to run another frame" and step it by hand rather than racing real timers.
function fakeRaf() {
  let nextId = 0;
  const pending = new Map<number, FrameRequestCallback>();
  const raf = (cb: FrameRequestCallback): number => { nextId += 1; pending.set(nextId, cb); return nextId; };
  const caf = (handle: number): void => { pending.delete(handle); };
  const step = (): void => {
    const callbacks = [...pending.values()];
    pending.clear();
    callbacks.forEach((cb) => cb(0));
  };
  return { raf, caf, step, pendingCount: () => pending.size };
}

// Fake GamepadEventSource: records listeners so tests can fire synthetic gamepadconnected /
// gamepaddisconnected events (as Heroic's discovery relies on) without a real `window`, and so
// stop() can be asserted against without leaking a real global listener.
function fakeTarget(): GamepadEventSource & {
  dispatch(type: 'gamepadconnected' | 'gamepaddisconnected', gamepad: Gamepad): void;
  listenerCount(type: 'gamepadconnected' | 'gamepaddisconnected'): number;
} {
  const listeners: Record<'gamepadconnected' | 'gamepaddisconnected', ((e: GamepadEvent) => void)[]> = {
    gamepadconnected: [], gamepaddisconnected: [],
  };
  return {
    addEventListener: (type, cb) => { listeners[type].push(cb); },
    removeEventListener: (type, cb) => { listeners[type] = listeners[type].filter((l) => l !== cb); },
    dispatch: (type, gamepad) => { listeners[type].forEach((cb) => cb({ gamepad } as GamepadEvent)); },
    listenerCount: (type) => listeners[type].length,
  };
}

const NO_BUTTONS = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
const A_PRESSED = [1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];

describe('GamepadPoller', () => {
  it('maps Y (button 3) to search and Start (button 9) to menu', () => {
    const press = (idx: number): NavIntent[] => {
      let frame = pad(NO_BUTTONS);
      const poller = new GamepadPoller({ getGamepads: () => [frame], now: () => 0 });
      const seen: NavIntent[] = [];
      poller.subscribe((i) => seen.push(i));
      poller.poll();
      const buttons = [...NO_BUTTONS]; buttons[idx] = 1;
      frame = pad(buttons); poller.poll();
      return seen;
    };
    expect(press(3)).toEqual(['search']);
    expect(press(9)).toEqual(['menu']);
  });

  it('emits confirm once on a fresh A press, not while held', () => {
    const time = 0;
    let frame = pad([0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]);
    const poller = new GamepadPoller({ getGamepads: () => [frame], now: () => time });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();                       // nothing pressed
    frame = pad([1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]); poller.poll(); // A down
    frame = pad([1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]); poller.poll(); // A still down
    expect(seen).toEqual(['confirm']);
  });

  it('repeats a held direction after the initial delay', () => {
    let time = 0;
    const down = pad([0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0]);
    const poller = new GamepadPoller({ getGamepads: () => [down], now: () => time });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();                 // t=0 first press -> down
    time = 100; poller.poll();     // within initial delay -> nothing
    time = 450; poller.poll();     // past 400ms -> repeat
    time = 580; poller.poll();     // past +120ms -> repeat
    expect(seen).toEqual(['down', 'down', 'down']);
  });

  it('maps left stick past deadzone to a direction', () => {
    const poller = new GamepadPoller({
      getGamepads: () => [pad([0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0], [0.9, 0, 0, 0])],
      now: () => 0 });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();
    expect(seen).toEqual(['right']);
  });

  it('maps right-stick axes and triggers to scroll/page intents', () => {
    const buttons = [...NO_BUTTONS];
    buttons[6] = 1;
    buttons[7] = 1;
    const poller = new GamepadPoller({
      getGamepads: () => [pad(buttons, [0, 0, -0.8, 0.8])], now: () => 0,
    });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();
    expect(new Set(seen)).toEqual(new Set(['scrollLeft', 'scrollDown', 'pageUp', 'pageDown']));
  });

  it('repeats held right-stick scrolling at cadence without navigation initial delay', () => {
    let time = 0;
    const poller = new GamepadPoller({
      getGamepads: () => [pad(NO_BUTTONS, [0, 0, 0, 0.8])], now: () => time,
    });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();
    time = 119; poller.poll();
    time = 120; poller.poll();
    expect(seen).toEqual(['scrollDown', 'scrollDown']);
  });

  it('selects a standard-mapped pad (existing behavior preserved)', () => {
    const p = pad(A_PRESSED, [0, 0, 0, 0], { mapping: 'standard', id: 'Xbox' });
    const poller = new GamepadPoller({ getGamepads: () => [p], now: () => 0 });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();
    expect(seen).toEqual(['confirm']);
    expect(poller.getStatus()).toEqual({
      connected: true, padCount: 1, id: 'Xbox', mapping: 'standard', nonStandard: false, hasInput: true, polling: false,
    });
  });

  it('accepts a non-standard pad (mapping "") instead of silently ignoring it — regression for the real hardware failure', () => {
    const p = pad(A_PRESSED, [0, 0, 0, 0], { mapping: '', id: 'rigbench-virtual-pad' });
    const poller = new GamepadPoller({ getGamepads: () => [p], now: () => 0 });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();
    expect(seen).toEqual(['confirm']);
    expect(poller.getStatus()).toEqual({
      connected: true, padCount: 1, id: 'rigbench-virtual-pad', mapping: '', nonStandard: true, hasInput: true, polling: false,
    });
  });

  it('prefers the standard pad for the reported id/mapping regardless of array order (standard first)', () => {
    const std = pad(NO_BUTTONS, [0, 0, 0, 0], { mapping: 'standard', id: 'Xbox', index: 0 });
    const nonStd = pad(NO_BUTTONS, [0, 0, 0, 0], { mapping: '', id: 'rigbench-virtual-pad', index: 1 });
    const poller = new GamepadPoller({ getGamepads: () => [std, nonStd], now: () => 0 });
    poller.poll();
    expect(poller.getStatus()).toEqual({
      connected: true, padCount: 2, id: 'Xbox', mapping: 'standard', nonStandard: false, hasInput: false, polling: false,
    });
  });

  it('prefers the standard pad for the reported id/mapping regardless of array order (non-standard first)', () => {
    const std = pad(NO_BUTTONS, [0, 0, 0, 0], { mapping: 'standard', id: 'Xbox', index: 1 });
    const nonStd = pad(NO_BUTTONS, [0, 0, 0, 0], { mapping: '', id: 'rigbench-virtual-pad', index: 0 });
    const poller = new GamepadPoller({ getGamepads: () => [nonStd, std], now: () => 0 });
    poller.poll();
    expect(poller.getStatus()).toEqual({
      connected: true, padCount: 2, id: 'Xbox', mapping: 'standard', nonStandard: false, hasInput: false, polling: false,
    });
  });

  it('skips null entries in the gamepads array', () => {
    const p = pad(A_PRESSED, [0, 0, 0, 0], { mapping: '', id: 'rigbench-virtual-pad' });
    const poller = new GamepadPoller({ getGamepads: () => [null, p, null], now: () => 0 });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();
    expect(seen).toEqual(['confirm']);
    const status = poller.getStatus();
    expect(status.id).toBe('rigbench-virtual-pad');
    expect(status.padCount).toBe(1);
  });

  it('getStatus reports disconnected when no pad is present', () => {
    const poller = new GamepadPoller({ getGamepads: () => [null, null], now: () => 0 });
    expect(poller.getStatus()).toEqual({ connected: false, padCount: 0, nonStandard: false, hasInput: false, polling: false });
  });

  // --- Regression coverage for the Steam Machine measurement: Steam Input exposes several
  // emulated pads (`pad 0`, `pad 1`, `pad 2`) and routes real input to only ONE of them, and
  // which one shifts across suspend/resume. The old code picked a single pad (first-match /
  // preferred-mapping) — a coin flip against which pad Steam was actually feeding. poll() must
  // now union every visible pad's intents.

  it('emits an intent held only on the SECOND pad in the array (would fail against old first-match code)', () => {
    const idle = pad(NO_BUTTONS, [0, 0, 0, 0], { id: 'pad 1', index: 1 });
    const live = pad(A_PRESSED, [0, 0, 0, 0], { id: 'pad 2', index: 2 });
    const poller = new GamepadPoller({ getGamepads: () => [idle, live], now: () => 0 });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();
    expect(seen).toEqual(['confirm']);
  });

  it('emits once, not twice, when an intent is held on BOTH pads at once', () => {
    const a = pad(A_PRESSED, [0, 0, 0, 0], { id: 'pad 0', index: 0 });
    const b = pad(A_PRESSED, [0, 0, 0, 0], { id: 'pad 2', index: 2 });
    const poller = new GamepadPoller({ getGamepads: () => [a, b], now: () => 0 });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();
    expect(seen).toEqual(['confirm']);
  });

  it('keeps an intent active when released on one pad but still held on the other', () => {
    let padA = pad(A_PRESSED, [0, 0, 0, 0], { id: 'pad 0', index: 0 });
    let padB = pad(A_PRESSED, [0, 0, 0, 0], { id: 'pad 2', index: 2 });
    const poller = new GamepadPoller({ getGamepads: () => [padA, padB], now: () => 0 });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();                       // both held -> one emit
    padA = pad(NO_BUTTONS, [0, 0, 0, 0], { id: 'pad 0', index: 0 }); // release on pad A only
    poller.poll();                       // still held on pad B -> no release, no re-emit (not repeatable)
    expect(seen).toEqual(['confirm']);
    // still tracked as active: releasing on the remaining pad now clears it
    padB = pad(NO_BUTTONS, [0, 0, 0, 0], { id: 'pad 2', index: 2 });
    poller.poll();
    padB = pad(A_PRESSED, [0, 0, 0, 0], { id: 'pad 2', index: 2 });
    poller.poll();                       // fresh press again -> emits again
    expect(seen).toEqual(['confirm', 'confirm']);
  });

  it('repeats a held direction on schedule when the held pad is not first in the array', () => {
    let time = 0;
    const idle = pad(NO_BUTTONS, [0, 0, 0, 0], { id: 'pad 0', index: 0 });
    const down = pad([0,0,0,0,0,0,0,0,0,0,0,0,0,1,0,0], [0, 0, 0, 0], { id: 'pad 2', index: 2 });
    const poller = new GamepadPoller({ getGamepads: () => [idle, down], now: () => time });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();                 // t=0 first press -> down
    time = 100; poller.poll();     // within initial delay -> nothing
    time = 450; poller.poll();     // past 400ms -> repeat
    time = 580; poller.poll();     // past +120ms -> repeat
    expect(seen).toEqual(['down', 'down', 'down']);
  });

  it('reports padCount and hasInput across all visible pads', () => {
    const idle = pad(NO_BUTTONS, [0, 0, 0, 0], { id: 'pad 0', index: 0 });
    const live = pad(A_PRESSED, [0, 0, 0, 0], { id: 'pad 2', index: 2 });
    const poller = new GamepadPoller({ getGamepads: () => [null, idle, live, null], now: () => 0 });
    expect(poller.getStatus()).toMatchObject({ connected: true, padCount: 2, hasInput: true });
  });

  // --- Event-driven discovery, matching Heroic Games Launcher (v2.22.0, read from its shipped
  // app.asar 2026-07-30): the rAF loop starts on `gamepadconnected` and stops once the last pad
  // disconnects, instead of spinning unconditionally from mount. That unconditional loop is what
  // the Steam Machine measurement showed doing nothing: navigator.getGamepads() returned four
  // nulls every frame while the browser process held a live /dev/input device open the whole time.

  describe('event-driven start/stop', () => {
    it('start() with no pads exposed emits nothing and does not spin the rAF loop', () => {
      const { raf, caf, pendingCount } = fakeRaf();
      vi.stubGlobal('requestAnimationFrame', raf);
      vi.stubGlobal('cancelAnimationFrame', caf);
      const target = fakeTarget();
      const poller = new GamepadPoller({ getGamepads: () => [null, null], now: () => 0, target });
      const seen: NavIntent[] = [];
      poller.subscribe((i) => seen.push(i));

      poller.start();

      expect(seen).toEqual([]);
      expect(pendingCount()).toBe(0);
      expect(poller.getStatus().polling).toBe(false);
      vi.unstubAllGlobals();
    });

    it('firing gamepadconnected starts polling, and a held button then emits its intent', () => {
      const { raf, caf, step } = fakeRaf();
      vi.stubGlobal('requestAnimationFrame', raf);
      vi.stubGlobal('cancelAnimationFrame', caf);
      const target = fakeTarget();
      let frame: Gamepad | null = null;
      const poller = new GamepadPoller({ getGamepads: () => [frame], now: () => 0, target });
      const seen: NavIntent[] = [];
      poller.subscribe((i) => seen.push(i));

      poller.start();
      expect(poller.getStatus().polling).toBe(false); // nothing connected yet -> loop not spinning

      frame = pad(A_PRESSED, [0, 0, 0, 0], { index: 0 });
      target.dispatch('gamepadconnected', frame);
      expect(poller.getStatus().polling).toBe(true);
      expect(seen).toEqual([]); // event fired, but no frame has run yet

      step(); // run the queued frame
      expect(seen).toEqual(['confirm']);
      vi.unstubAllGlobals();
    });

    it('gamepaddisconnected for the only pad stops the loop; a later gamepadconnected restarts it', () => {
      const { raf, caf, pendingCount } = fakeRaf();
      vi.stubGlobal('requestAnimationFrame', raf);
      vi.stubGlobal('cancelAnimationFrame', caf);
      const target = fakeTarget();
      const gp = pad(NO_BUTTONS, [0, 0, 0, 0], { index: 3 });
      const poller = new GamepadPoller({ getGamepads: () => [gp], now: () => 0, target });

      poller.start();
      target.dispatch('gamepadconnected', gp);
      expect(poller.getStatus().polling).toBe(true);

      target.dispatch('gamepaddisconnected', gp);
      expect(poller.getStatus().polling).toBe(false);
      expect(pendingCount()).toBe(0); // the pending frame was cancelled, not just ignored

      target.dispatch('gamepadconnected', gp);
      expect(poller.getStatus().polling).toBe(true);
      vi.unstubAllGlobals();
    });

    it('picks up a pad already present at start() without waiting for an event', () => {
      const { raf, caf } = fakeRaf();
      vi.stubGlobal('requestAnimationFrame', raf);
      vi.stubGlobal('cancelAnimationFrame', caf);
      const target = fakeTarget();
      const gp = pad(NO_BUTTONS, [0, 0, 0, 0], { index: 0 });
      const poller = new GamepadPoller({ getGamepads: () => [gp], now: () => 0, target });

      poller.start();

      expect(poller.getStatus().polling).toBe(true);
      vi.unstubAllGlobals();
    });

    it('stop() removes the gamepadconnected/gamepaddisconnected listeners from the injected target', () => {
      const target = fakeTarget();
      const poller = new GamepadPoller({ getGamepads: () => [null], now: () => 0, target });

      poller.start();
      expect(target.listenerCount('gamepadconnected')).toBe(1);
      expect(target.listenerCount('gamepaddisconnected')).toBe(1);

      poller.stop();
      expect(target.listenerCount('gamepadconnected')).toBe(0);
      expect(target.listenerCount('gamepaddisconnected')).toBe(0);
    });
  });

  // --- Valve-vs-emulated dedupe, ported from Heroic's shipped bundle: Steam Input can expose
  // both the real Valve device (id contains "Vendor: 28de") and a synthetic Xbox-style pad
  // mirroring it. Heroic trusts the Valve pad and drops any non-Valve pad within 10ms of a
  // Valve pad's timestamp. We measured exactly this duplication on the Steam Machine.

  describe('Valve vs. Steam Input twin dedupe', () => {
    it('emits once when a Valve pad and a non-Valve twin (5ms apart) both hold the same button', () => {
      const valve = pad(A_PRESSED, [0, 0, 0, 0], {
        id: 'Valve Software Steam Controller (Vendor: 28de Product: 1142)', index: 0, timestamp: 1000,
      });
      const twin = pad(A_PRESSED, [0, 0, 0, 0], {
        id: 'Microsoft X-Box 360 pad 0 (STANDARD GAMEPAD Vendor: 045e Product: 028e)', index: 1, timestamp: 1005,
      });
      const poller = new GamepadPoller({ getGamepads: () => [valve, twin], now: () => 0 });
      const seen: NavIntent[] = [];
      poller.subscribe((i) => seen.push(i));
      poller.poll();
      expect(seen).toEqual(['confirm']);
    });

    it('processes a non-Valve pad whose timestamp is far (500ms) from the Valve pad — not a twin', () => {
      const valve = pad(NO_BUTTONS, [0, 0, 0, 0], {
        id: 'Valve Software Steam Controller (Vendor: 28de Product: 1142)', index: 0, timestamp: 1000,
      });
      const other = pad(A_PRESSED, [0, 0, 0, 0], {
        id: 'Microsoft X-Box 360 pad 0 (STANDARD GAMEPAD Vendor: 045e Product: 028e)', index: 1, timestamp: 1500,
      });
      const poller = new GamepadPoller({ getGamepads: () => [valve, other], now: () => 0 });
      const seen: NavIntent[] = [];
      poller.subscribe((i) => seen.push(i));
      poller.poll();
      expect(seen).toEqual(['confirm']);
    });

    it('processes ordinary non-Valve pads normally when no Valve pad is present at all', () => {
      const p = pad(A_PRESSED, [0, 0, 0, 0], {
        id: 'Microsoft X-Box 360 pad 0 (STANDARD GAMEPAD Vendor: 045e Product: 028e)', index: 0, timestamp: 1000,
      });
      const poller = new GamepadPoller({ getGamepads: () => [p], now: () => 0 });
      const seen: NavIntent[] = [];
      poller.subscribe((i) => seen.push(i));
      poller.poll();
      expect(seen).toEqual(['confirm']);
    });
  });
});
