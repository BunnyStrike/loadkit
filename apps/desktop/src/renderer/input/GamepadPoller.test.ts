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
    expect(poller.getStatus()).toEqual({
      connected: true, padCount: 1, id: 'Xbox', mapping: 'standard', nonStandard: false, hasInput: true,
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
      connected: true, padCount: 1, id: 'rigbench-virtual-pad', mapping: '', nonStandard: true, hasInput: true,
    });
  });

  it('prefers the standard pad for the reported id/mapping regardless of array order (standard first)', () => {
    const std = pad(NO_BUTTONS, [0, 0, 0, 0], { mapping: 'standard', id: 'Xbox', index: 0 });
    const nonStd = pad(NO_BUTTONS, [0, 0, 0, 0], { mapping: '', id: 'rigbench-virtual-pad', index: 1 });
    const poller = new GamepadPoller({ getGamepads: () => [std, nonStd], now: () => 0 });
    poller.poll();
    expect(poller.getStatus()).toEqual({
      connected: true, padCount: 2, id: 'Xbox', mapping: 'standard', nonStandard: false, hasInput: false,
    });
  });

  it('prefers the standard pad for the reported id/mapping regardless of array order (non-standard first)', () => {
    const std = pad(NO_BUTTONS, [0, 0, 0, 0], { mapping: 'standard', id: 'Xbox', index: 1 });
    const nonStd = pad(NO_BUTTONS, [0, 0, 0, 0], { mapping: '', id: 'rigbench-virtual-pad', index: 0 });
    const poller = new GamepadPoller({ getGamepads: () => [nonStd, std], now: () => 0 });
    poller.poll();
    expect(poller.getStatus()).toEqual({
      connected: true, padCount: 2, id: 'Xbox', mapping: 'standard', nonStandard: false, hasInput: false,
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
    expect(poller.getStatus()).toEqual({ connected: false, padCount: 0, nonStandard: false, hasInput: false });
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
});
