import { describe, it, expect, vi } from 'vitest';
import { GamepadPoller } from './GamepadPoller';
import type { NavIntent } from '@shared/types';

function pad(buttons: number[], axes: number[] = [0, 0, 0, 0]): Gamepad {
  return { buttons: buttons.map((v) => ({ pressed: v === 1, value: v })),
    axes, mapping: 'standard', id: 'Xbox', connected: true, index: 0, timestamp: 0,
    hapticActuators: [], vibrationActuator: null } as unknown as Gamepad;
}

describe('GamepadPoller', () => {
  it('emits confirm once on a fresh A press, not while held', () => {
    let time = 0;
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
});
