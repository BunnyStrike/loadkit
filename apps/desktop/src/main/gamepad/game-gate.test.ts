import { describe, it, expect, vi } from 'vitest';
import { createGameGate, gamescopeFront, readGamescopeFront } from './game-gate';

// Read on the Steam Machine (2026-10-27) with `xprop -root` on gamescope's :0: Loadkit (pid 41080) owns
// window 6291460 under its shortcut's app id; 31457333 is Steam's own UI (769).
const FOCUSABLE = 'GAMESCOPE_FOCUSABLE_WINDOWS(CARDINAL) = 6291460, 3219050300, 41080, 31457333, 769, 25849';
const front = (window: number) => `GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = ${window}\n${FOCUSABLE}\n`;

describe('gamescopeFront', () => {
  it('says Loadkit is in front when the focused window is one of its own', () => {
    expect(gamescopeFront(front(6291460), 41080)).toBe(true);
  });
  it('says Loadkit is not in front when another app owns the focused window', () => {
    expect(gamescopeFront(front(31457333), 41080)).toBe(false);
  });
  it('treats a focused window gamescope does not list (a game still opening) as not Loadkit', () => {
    expect(gamescopeFront(front(77), 41080)).toBe(false);
  });
  it('cannot say without gamescope', () => {
    expect(gamescopeFront('GAMESCOPE_FOCUSED_WINDOW:  not found.\nGAMESCOPE_FOCUSABLE_WINDOWS:  not found.\n', 41080)).toBeNull();
    expect(gamescopeFront('', 41080)).toBeNull();
  });
});

describe('readGamescopeFront', () => {
  it('asks each display until one is gamescope\'s, then stays with it', async () => {
    const xprop = vi.fn(async (display: string) => display === ':0' ? front(6291460) : 'GAMESCOPE_FOCUSED_WINDOW:  not found.\n');
    const read = readGamescopeFront({ displays: [':1', ':0'], xprop, pid: 41080 });
    expect(await read()).toBe(true);
    expect(await read()).toBe(true);
    expect(xprop.mock.calls.map(([d]) => d)).toEqual([':1', ':0', ':0']);
  });
  it('cannot say when xprop is missing or no display is gamescope\'s', async () => {
    const missing = readGamescopeFront({ displays: [':0'], xprop: async () => { throw new Error('ENOENT'); }, pid: 1 });
    expect(await missing()).toBeNull();
    const plain = readGamescopeFront({ displays: [':0'], xprop: async () => '', pid: 1 });
    expect(await plain()).toBeNull();
  });
});

describe('createGameGate', () => {
  const gate = (o: { running?: boolean | Error; front?: boolean | null; focused?: boolean }) => createGameGate({
    gameRunning: async () => { if (o.running instanceof Error) throw o.running; return o.running ?? false; },
    loadkitInFront: async () => o.front ?? null,
    windowFocused: () => o.focused ?? false,
  });

  it('passes presses through while no game runs, whatever is in front', async () => {
    const g = gate({ running: false, front: false });
    await g.refresh();
    expect(g.suspended()).toBe(false);
  });
  it('holds presses while a game runs in front of Loadkit', async () => {
    const g = gate({ running: true, front: false, focused: true });
    await g.refresh();
    expect(g.suspended()).toBe(true);
  });
  it('passes presses through when Loadkit is back in front with the game in the background', async () => {
    const g = gate({ running: true, front: true, focused: false });
    await g.refresh();
    expect(g.suspended()).toBe(false);
  });
  it('falls back to the window\'s focus when gamescope cannot say', async () => {
    const away = gate({ running: true, front: null, focused: false });
    await away.refresh();
    expect(away.suspended()).toBe(true);
    const here = gate({ running: true, front: null, focused: true });
    await here.refresh();
    expect(here.suspended()).toBe(false);
  });
  it('never holds presses because the running-game check failed', async () => {
    const g = gate({ running: new Error('proc unreadable'), front: false });
    await g.refresh();
    expect(g.suspended()).toBe(false);
  });
  it('lets go once the game ends', async () => {
    let running = true;
    const g = createGameGate({ gameRunning: async () => running, loadkitInFront: async () => false, windowFocused: () => false });
    await g.refresh();
    expect(g.suspended()).toBe(true);
    running = false;
    await g.refresh();
    expect(g.suspended()).toBe(false);
  });
  it('runs one check at a time', async () => {
    let finish!: (v: boolean) => void;
    const gameRunning = vi.fn(() => new Promise<boolean>((r) => { finish = r; }));
    const g = createGameGate({ gameRunning, loadkitInFront: async () => false, windowFocused: () => false });
    const first = g.refresh();
    void g.refresh();
    finish(true);
    await first;
    expect(gameRunning).toHaveBeenCalledTimes(1);
    expect(g.suspended()).toBe(true);
  });
});
