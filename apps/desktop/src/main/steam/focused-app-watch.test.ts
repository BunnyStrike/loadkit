import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { focusedAppFromLine, watchFocusedApp } from './focused-app-watch';

function fakeChild() {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: vi.fn() });
  return child;
}

describe('focusedAppFromLine', () => {
  it('reads the app from an xprop -spy line', () => {
    expect(focusedAppFromLine('GAMESCOPE_FOCUSED_APP(CARDINAL) = 769')).toBe('769');
  });
  it('ignores no app, a missing property and other output', () => {
    expect(focusedAppFromLine('GAMESCOPE_FOCUSED_APP(CARDINAL) = 0')).toBeNull();
    expect(focusedAppFromLine('GAMESCOPE_FOCUSED_APP:  not found.')).toBeNull();
    expect(focusedAppFromLine('')).toBeNull();
  });
});

describe('watchFocusedApp', () => {
  it('reports each change once, across split chunks', async () => {
    const child = fakeChild();
    const seen: string[] = [];
    const spawn = vi.fn(() => child);
    watchFocusedApp({ display: ':0', spawn, onApp: (a) => seen.push(a), later: () => undefined });
    expect(spawn).toHaveBeenCalledWith('xprop', ['-display', ':0', '-spy', '-root', 'GAMESCOPE_FOCUSED_APP', 'GAMESCOPE_FOCUSED_WINDOW']);
    child.stdout.write('GAMESCOPE_FOCUSED_APP(CARDINAL) = 32');
    child.stdout.write('19050300\nGAMESCOPE_FOCUSED_APP(CARDINAL) = 3219050300\nGAMESCOPE_FOCUSED_APP(CARDINAL) = 769\n');
    await new Promise((r) => setImmediate(r));
    expect(seen).toEqual(['3219050300', '769']);
  });

  it('reports a move when only the window changes, as with a game Loadkit started itself', async () => {
    const child = fakeChild();
    const onMove = vi.fn();
    const onLive = vi.fn();
    const onApp = vi.fn();
    watchFocusedApp({ display: ':0', spawn: () => child, onApp, onMove, onLive, later: () => undefined });
    child.stdout.write('GAMESCOPE_FOCUSED_APP(CARDINAL) = 3219050300\nGAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 10\n');
    await new Promise((r) => setImmediate(r));
    expect(onLive.mock.calls).toEqual([[true]]);
    onMove.mockClear();
    child.stdout.write('GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 20\n');
    await new Promise((r) => setImmediate(r));
    expect(onMove.mock.calls).toEqual([[true]]);
    // The same window again can be a move there and back that xprop was too late to read, so it is still reported.
    child.stdout.write('GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 20\n');
    await new Promise((r) => setImmediate(r));
    expect(onMove.mock.calls).toEqual([[true], [false]]);
    expect(onApp).toHaveBeenCalledTimes(1);
    child.emit('close');
    expect(onLive.mock.calls).toEqual([[true], [false]]);
  });

  it('ignores what was still on its way when it was stopped', async () => {
    const child = fakeChild();
    const onMove = vi.fn();
    const onLive = vi.fn();
    const stop = watchFocusedApp({ display: ':0', spawn: () => child, onApp: () => undefined, onMove, onLive, later: () => undefined });
    stop();
    child.stdout.write('GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 20\n');
    await new Promise((r) => setImmediate(r));
    expect(onMove).not.toHaveBeenCalled();
    expect(onLive).not.toHaveBeenCalled();
  });

  it('is not live without a focused window to follow', async () => {
    const child = fakeChild();
    const onLive = vi.fn();
    watchFocusedApp({ display: ':0', spawn: () => child, onApp: () => undefined, onLive, later: () => undefined });
    child.stdout.write('GAMESCOPE_FOCUSED_APP(CARDINAL) = 769\nGAMESCOPE_FOCUSED_WINDOW:  not found.\n');
    await new Promise((r) => setImmediate(r));
    expect(onLive).not.toHaveBeenCalled();
  });

  it('starts again after xprop exits, and stops for good when told', () => {
    const children = [fakeChild(), fakeChild()];
    const spawn = vi.fn(() => children[spawn.mock.calls.length - 1]!);
    const timers: (() => void)[] = [];
    const stop = watchFocusedApp({ display: ':0', spawn, onApp: () => undefined, later: (fn) => timers.push(fn) });
    children[0]!.emit('close');
    timers.shift()!();
    expect(spawn).toHaveBeenCalledTimes(2);
    stop();
    expect(children[1]!.kill).toHaveBeenCalled();
    children[1]!.emit('close');
    expect(timers).toEqual([]);
  });

  it('gives up without throwing when xprop cannot start', () => {
    const child = fakeChild();
    const timers: (() => void)[] = [];
    const log = vi.fn();
    watchFocusedApp({ display: ':0', spawn: () => child, onApp: () => undefined, later: (fn) => timers.push(fn), log });
    child.emit('error', new Error('ENOENT'));
    child.emit('close');
    expect(timers).toEqual([]);
    expect(log).toHaveBeenCalled();
  });
});
