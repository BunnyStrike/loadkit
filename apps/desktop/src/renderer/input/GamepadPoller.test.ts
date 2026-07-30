import { describe, it, expect, vi } from 'vitest';
import { GamepadPoller } from './GamepadPoller';
import type { NavIntent } from '@shared/types';

function pad(
  buttons: number[],
  axes: number[] = [0, 0, 0, 0],
  opts?: { mapping?: string; id?: string; index?: number },
): Gamepad {
  return { buttons: buttons.map((v) => ({ pressed: v === 1, value: v })),
    axes, mapping: opts?.mapping ?? 'standard', id: opts?.id ?? 'Xbox', connected: true,
    index: opts?.index ?? 0, timestamp: 0,
    hapticActuators: [], vibrationActuator: null } as unknown as Gamepad;
}

const NO_BUTTONS = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
const A_PRESSED = [1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];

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

  it('selects a standard-mapped pad (existing behavior preserved)', () => {
    const p = pad(A_PRESSED, [0, 0, 0, 0], { mapping: 'standard', id: 'Xbox' });
    const poller = new GamepadPoller({ getGamepads: () => [p], now: () => 0 });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();
    expect(seen).toEqual(['confirm']);
    expect(poller.getStatus()).toEqual({ connected: true, id: 'Xbox', mapping: 'standard', nonStandard: false });
  });

  it('accepts a non-standard pad (mapping "") instead of silently ignoring it — regression for the real hardware failure', () => {
    const p = pad(A_PRESSED, [0, 0, 0, 0], { mapping: '', id: 'rigbench-virtual-pad' });
    const poller = new GamepadPoller({ getGamepads: () => [p], now: () => 0 });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();
    expect(seen).toEqual(['confirm']);
    expect(poller.getStatus()).toEqual({
      connected: true, id: 'rigbench-virtual-pad', mapping: '', nonStandard: true,
    });
  });

  it('prefers the standard pad over a non-standard pad regardless of array order (standard first)', () => {
    const std = pad(NO_BUTTONS, [0, 0, 0, 0], { mapping: 'standard', id: 'Xbox', index: 0 });
    const nonStd = pad(NO_BUTTONS, [0, 0, 0, 0], { mapping: '', id: 'rigbench-virtual-pad', index: 1 });
    const poller = new GamepadPoller({ getGamepads: () => [std, nonStd], now: () => 0 });
    poller.poll();
    expect(poller.getStatus()).toEqual({ connected: true, id: 'Xbox', mapping: 'standard', nonStandard: false });
  });

  it('prefers the standard pad over a non-standard pad regardless of array order (non-standard first)', () => {
    const std = pad(NO_BUTTONS, [0, 0, 0, 0], { mapping: 'standard', id: 'Xbox', index: 1 });
    const nonStd = pad(NO_BUTTONS, [0, 0, 0, 0], { mapping: '', id: 'rigbench-virtual-pad', index: 0 });
    const poller = new GamepadPoller({ getGamepads: () => [nonStd, std], now: () => 0 });
    poller.poll();
    expect(poller.getStatus()).toEqual({ connected: true, id: 'Xbox', mapping: 'standard', nonStandard: false });
  });

  it('skips null entries in the gamepads array', () => {
    const p = pad(A_PRESSED, [0, 0, 0, 0], { mapping: '', id: 'rigbench-virtual-pad' });
    const poller = new GamepadPoller({ getGamepads: () => [null, p, null], now: () => 0 });
    const seen: NavIntent[] = [];
    poller.subscribe((i) => seen.push(i));
    poller.poll();
    expect(seen).toEqual(['confirm']);
    expect(poller.getStatus().id).toBe('rigbench-virtual-pad');
  });

  it('getStatus reports disconnected when no pad is present', () => {
    const poller = new GamepadPoller({ getGamepads: () => [null, null], now: () => 0 });
    expect(poller.getStatus()).toEqual({ connected: false, nonStandard: false });
  });
});
