import { describe, it, expect, vi } from 'vitest';
import { createGameGate, descendsFrom, gamescopeFront, holdForGames, parentFromStat, readGamescopeFront, type GameGateDeps } from './game-gate';

// Read on the Steam Machine (2026-10-27) with `xprop -root` on gamescope's :0: Loadkit (pid 41080) owns
// window 6291460 under its shortcut's app id; 31457333 is Steam's own UI (769).
const FOCUSABLE = 'GAMESCOPE_FOCUSABLE_WINDOWS(CARDINAL) = 6291460, 3219050300, 41080, 31457333, 769, 25849';
const focused = (window: number) => `GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = ${window}\n${FOCUSABLE}\n`;
const ABSENT = 'GAMESCOPE_FOCUSED_WINDOW:  not found.\nGAMESCOPE_FOCUSABLE_WINDOWS:  not found.\n';

describe('gamescopeFront', () => {
  it('names the pid that owns the focused window', () => {
    expect(gamescopeFront(focused(6291460))).toEqual({ pid: 41080 });
    expect(gamescopeFront(focused(31457333))).toEqual({ pid: 25849 });
  });
  it('reads the focused app, which moves to Steam\'s UI (769) while the window stays the owner\'s', () => {
    // Measured on the Steam Machine, 2026-10-30: Steam's menu open over Loadkit.
    const menu = `GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 6291460\nGAMESCOPE_FOCUSED_APP(CARDINAL) = 769\n${FOCUSABLE}\n`;
    expect(gamescopeFront(menu)).toEqual({ pid: 41080, app: 769 });
  });
  it('knows a focused window it does not list (a game still opening) is nobody it can name', () => {
    expect(gamescopeFront(focused(77))).toEqual({ pid: null });
  });
  it('cannot say without gamescope, without a focused window, or without the list', () => {
    expect(gamescopeFront(ABSENT)).toBeNull();
    expect(gamescopeFront('')).toBeNull();
    expect(gamescopeFront(`GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 0\n${FOCUSABLE}\n`)).toBeNull();
    expect(gamescopeFront('GAMESCOPE_FOCUSED_WINDOW(CARDINAL) = 6291460\nGAMESCOPE_FOCUSABLE_WINDOWS:  not found.\n')).toBeNull();
  });
});

describe('readGamescopeFront', () => {
  it('asks each display until one is gamescope\'s, then stays with it until it stops answering', async () => {
    let zero = focused(6291460);
    const xprop = vi.fn(async (display: string) => display === ':0' ? zero : ABSENT);
    const read = readGamescopeFront({ displays: [':1', ':0'], xprop });
    expect(await read()).toEqual({ pid: 41080 });
    expect(await read()).toEqual({ pid: 41080 });
    zero = ABSENT;
    expect(await read()).toBeNull();
    expect(await read()).toBeNull();
    expect(xprop.mock.calls.map(([d]) => d)).toEqual([':1', ':0', ':0', ':0', ':1', ':0']);
  });
  it('cannot say when xprop is missing', async () => {
    const read = readGamescopeFront({ displays: [':0'], xprop: async () => { throw new Error('ENOENT'); } });
    expect(await read()).toBeNull();
  });
});

describe('descendsFrom', () => {
  const parents = new Map([[300, 200], [200, 100], [100, 1], [50, 1]]);
  const parentOf = async (pid: number) => parents.get(pid) ?? null;
  it('follows parents up to Loadkit', async () => {
    expect(await descendsFrom(300, 100, parentOf)).toBe(true);
  });
  it('stops at init or a vanished parent', async () => {
    expect(await descendsFrom(50, 100, parentOf)).toBe(false);
    expect(await descendsFrom(999, 100, parentOf)).toBe(false);
  });
  it('reads the parent past a command name with spaces and brackets', () => {
    expect(parentFromStat('4242 (Web Content (x)) S 41080 4242 4242 0 -1')).toBe(41080);
    expect(parentFromStat('garbage')).toBeNull();
  });
});

describe('createGameGate', () => {
  const LOADKIT = 41080, GAME = 55161, STEAM = 25849;
  const gate = (o: Partial<{ app: number; front: number | null | 'none' | Error; running: boolean | Error; child: boolean; focused: boolean }>, extra: Partial<GameGateDeps> = {}) => {
    const deps = {
      pid: LOADKIT,
      front: vi.fn(async () => {
        if (o.front instanceof Error) throw o.front;
        return o.front === 'none' ? null : { pid: 'front' in o ? o.front as number | null : LOADKIT, app: o.app };
      }),
      gameRunning: vi.fn(async () => { if (o.running instanceof Error) throw o.running; return o.running ?? false; }),
      startedByLoadkit: vi.fn(async () => o.child ?? false),
      windowFocused: () => o.focused ?? false,
      ...extra,
    };
    return { g: createGameGate(deps), deps };
  };

  it('holds presses while a running game is in front', async () => {
    expect(await gate({ front: GAME, running: true, focused: true }).g.suspended()).toBe(true);
  });
  it('holds presses while a game opening (a window gamescope does not list yet) is in front', async () => {
    expect(await gate({ front: null, running: true }).g.suspended()).toBe(true);
  });
  it('holds presses while something Loadkit started is in front, even with no Steam game', async () => {
    const { g, deps } = gate({ front: GAME, running: false, child: true });
    expect(await g.suspended()).toBe(true);
    expect(deps.startedByLoadkit).toHaveBeenCalledWith(GAME);
  });
  it('passes presses through when Loadkit is in front, game or not, without scanning for one', async () => {
    const { g, deps } = gate({ front: LOADKIT, running: true, focused: false });
    expect(await g.suspended()).toBe(false);
    expect(deps.gameRunning).not.toHaveBeenCalled();
  });
  it('holds presses while Steam\'s UI has the focus, though the window in front is still Loadkit\'s', async () => {
    const { g, deps } = gate({ front: LOADKIT, app: 769, running: false, focused: true });
    expect(await g.suspended()).toBe(true);
    expect(deps.gameRunning).not.toHaveBeenCalled();
  });
  it('passes presses through when Loadkit\'s own app has the focus', async () => {
    expect(await gate({ front: LOADKIT, app: 3219050300, running: true }).g.suspended()).toBe(false);
  });
  it('lets go once Steam\'s menu closes', async () => {
    let t = 0;
    const front = vi.fn(async () => ({ pid: LOADKIT, app: 769 as number | undefined }));
    const g = gate({}, { front, now: () => t }).g;
    expect(await g.suspended()).toBe(true);
    front.mockResolvedValue({ pid: LOADKIT, app: 3219050300 });
    t += 1000;
    expect(await g.suspended()).toBe(false);
  });
  it('passes presses through with Steam\'s window in front, no game, and no focused app to read', async () => {
    expect(await gate({ front: STEAM, running: false, child: false }).g.suspended()).toBe(false);
  });
  it('falls back to the window\'s focus when gamescope cannot say', async () => {
    expect(await gate({ front: 'none', running: true, focused: false }).g.suspended()).toBe(true);
    expect(await gate({ front: 'none', running: true, focused: true }).g.suspended()).toBe(false);
    expect(await gate({ front: new Error('xprop'), running: false, focused: false }).g.suspended()).toBe(false);
  });
  it('lets presses through again when a check fails, and says so', async () => {
    let running: boolean | Error = true;
    let at = 0;
    const log = vi.fn();
    const g = createGameGate({ pid: LOADKIT, front: async () => ({ pid: GAME }), gameRunning: async () => { if (running instanceof Error) throw running; return running; },
      startedByLoadkit: async () => false, windowFocused: () => false, now: () => at, log });
    expect(await g.suspended()).toBe(true);
    running = new Error('proc unreadable');
    at = 1000;
    expect(await g.suspended()).toBe(false);
    expect(log.mock.calls).toEqual([[true, 'gamescope', 'gameRunning'], [false, 'failed', 'failed']]);
  });
  it('lets presses through when a check hangs past the timeout', async () => {
    vi.useFakeTimers();
    try {
      const g = createGameGate({ pid: LOADKIT, front: async () => ({ pid: GAME }), gameRunning: () => new Promise<boolean>(() => {}),
        startedByLoadkit: async () => true, windowFocused: () => false }, 250, 2000);
      const answer = g.suspended();
      await vi.advanceTimersByTimeAsync(2000);
      expect(await answer).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
  it('lets go once the game ends', async () => {
    let running = true;
    let at = 0;
    const g = createGameGate({ pid: LOADKIT, front: async () => ({ pid: GAME }), gameRunning: async () => running, startedByLoadkit: async () => false,
      windowFocused: () => false, now: () => at });
    expect(await g.suspended()).toBe(true);
    running = false;
    at = 1000;
    expect(await g.suspended()).toBe(false);
  });
  it('reuses a fresh answer and shares one check between presses that arrive together', async () => {
    let at = 0;
    const front = vi.fn(async () => ({ pid: LOADKIT }));
    const g = createGameGate({ pid: LOADKIT, front, gameRunning: async () => false, startedByLoadkit: async () => false, windowFocused: () => true, now: () => at }, 250);
    await Promise.all([g.suspended(), g.suspended()]);
    at = 249;
    await g.suspended();
    expect(front).toHaveBeenCalledTimes(1);
    at = 250;
    await g.suspended();
    expect(front).toHaveBeenCalledTimes(2);
  });
  it('reuses a hold only briefly, so the pad comes back soon after a game quits (LOAD-159)', async () => {
    let at = 0;
    let front: { pid: number } = { pid: GAME };
    const g = createGameGate({ pid: LOADKIT, front: async () => front, gameRunning: async () => true, startedByLoadkit: async () => false,
      windowFocused: () => false, now: () => at }, 250, 2000, 50);
    expect(await g.suspended()).toBe(true);
    front = { pid: LOADKIT };
    at = 49;
    expect(await g.suspended()).toBe(true);
    at = 50;
    expect(await g.suspended()).toBe(false);
  });
  it('checks again at once after invalidate(), when gamescope says the focus moved', async () => {
    let at = 0;
    let front: { pid: number; app?: number } = { pid: GAME, app: 70 };
    const log = vi.fn();
    const g = createGameGate({ pid: LOADKIT, front: async () => front, gameRunning: async () => true, startedByLoadkit: async () => false,
      windowFocused: () => false, now: () => at, log }, 250, 2000, 50);
    expect(await g.suspended()).toBe(true);
    front = { pid: LOADKIT, app: 3219050300 };
    at = 1;
    g.invalidate();
    expect(await g.suspended()).toBe(false);
    expect(log.mock.calls).toEqual([[true, 'gamescope', 'gameRunning'], [false, 'gamescope', 'loadkit']]);
  });
  it('reuses "Loadkit is in front" until the focus moves, while every move is heard (LOAD-158)', async () => {
    let at = 0;
    let pid = LOADKIT;
    const front = vi.fn(async () => ({ pid }));
    const g = createGameGate({ pid: LOADKIT, front, gameRunning: async () => false, startedByLoadkit: async (p) => p === GAME, windowFocused: () => true, now: () => at }, 250);
    g.following(true);
    expect(await g.suspended()).toBe(false);
    at = 60_000;
    expect(await g.suspended()).toBe(false);
    expect(front).toHaveBeenCalledTimes(1);
    pid = GAME;
    g.invalidate();
    expect(await g.suspended()).toBe(true);
    // Moves are no longer heard: back to checking by age.
    pid = LOADKIT;
    at += 1000;
    expect(await g.suspended()).toBe(false);
    g.following(false);
    pid = GAME;
    at += 250;
    expect(await g.suspended()).toBe(true);
  });
  it('looks again at a window gamescope has not listed yet, rather than reusing that answer', async () => {
    let pid: number | null = null;
    const g = createGameGate({ pid: LOADKIT, front: async () => ({ pid }), gameRunning: async () => false, startedByLoadkit: async (p) => p === GAME, windowFocused: () => false, now: () => 0 });
    g.following(true);
    expect(await g.suspended()).toBe(false);
    pid = GAME;
    expect(await g.suspended()).toBe(true);
  });
  it('does not reuse an answer from a check that started before invalidate()', async () => {
    let at = 0;
    let release!: () => void;
    const front = vi.fn(async () => { await new Promise<void>((r) => { release = r; }); return { pid: LOADKIT }; });
    const g = createGameGate({ pid: LOADKIT, front, gameRunning: async () => false, startedByLoadkit: async () => false,
      windowFocused: () => true, now: () => at }, 250);
    const first = g.suspended();
    await Promise.resolve();
    g.invalidate();
    release();
    expect(await first).toBe(false);
    front.mockResolvedValue({ pid: LOADKIT });
    at = 1;
    await g.suspended();
    expect(front).toHaveBeenCalledTimes(2);
  });
  it('does not hand a press after invalidate() the check that was already running', async () => {
    let release!: () => void;
    let front = GAME;
    const g = createGameGate({ pid: LOADKIT, front: async () => { const pid = front; if (pid === GAME) await new Promise<void>((r) => { release = r; }); return { pid }; },
      gameRunning: async () => true, startedByLoadkit: async () => false, windowFocused: () => true, now: () => 0 });
    const before = g.suspended();
    front = LOADKIT;
    g.invalidate();
    const after = g.suspended();
    expect(await after).toBe(false);
    release();
    expect(await before).toBe(true);
    expect(await g.suspended()).toBe(false);
  });
  it('says why it holds or lets go', async () => {
    const reasons = async (o: Parameters<typeof gate>[0]) => {
      const log = vi.fn();
      const { g } = gate(o, { log });
      await g.suspended();
      return log.mock.calls[0]?.[2];
    };
    expect(await reasons({ front: LOADKIT, app: 769 })).toBe('steamUi');
    expect(await reasons({ front: GAME, running: true })).toBe('gameRunning');
    expect(await reasons({ front: GAME, running: false, child: true })).toBe('loadkitChild');
    expect(await reasons({ front: 'none', running: true, focused: false })).toBe('focus');
  });
});

describe('holdForGames', () => {
  it('drops presses the game owns and keeps the rest in order', async () => {
    const answers = [false, true, false];
    const sent: string[] = [];
    const forward = holdForGames({ suspended: async () => answers.shift() ?? false }, (i: string) => sent.push(i));
    forward('down');
    forward('confirm');
    forward('up');
    await vi.waitFor(() => expect(sent).toEqual(['down', 'up']));
  });
  it('tells an observer about each press it drops', async () => {
    const answers = [false, true];
    const sent: string[] = [];
    const held: string[] = [];
    const forward = holdForGames({ suspended: async () => answers.shift() ?? false }, (i: string) => sent.push(i), (i) => held.push(i));
    forward('down');
    forward('confirm');
    await vi.waitFor(() => expect(held).toEqual(['confirm']));
    expect(sent).toEqual(['down']);
  });
  it('keeps going after a press fails to forward', async () => {
    const sent: string[] = [];
    const forward = holdForGames({ suspended: async () => false }, (i: string) => { if (i === 'bad') throw new Error('gone'); sent.push(i); });
    forward('bad');
    forward('down');
    await vi.waitFor(() => expect(sent).toEqual(['down']));
  });
});
