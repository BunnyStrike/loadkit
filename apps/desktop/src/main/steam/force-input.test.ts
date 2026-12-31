import { describe, it, expect, vi } from 'vitest';
import {
  steamForceInputPlan,
  forceSteamInput,
  writeSteamPipe,
  createFocusRefireThrottle,
  createSteamInputArbiter,
  otherSteamGameRunning,
  releaseSteamInputBeforeExit,
  STEAM_FORCE_INPUT_RELEASE_URL,
} from './force-input';

describe('steamForceInputPlan', () => {
  it('linux + numeric SteamAppId → a plan built from the env app id', () => {
    const plan = steamForceInputPlan({ SteamAppId: '3219050300' }, 'linux');
    expect(plan).toEqual({ appId: '3219050300', url: 'steam://forceinputappid/3219050300' });
  });

  it('never hardcodes the app id — a different env value produces a different url', () => {
    const plan = steamForceInputPlan({ SteamAppId: '42' }, 'linux');
    expect(plan).toEqual({ appId: '42', url: 'steam://forceinputappid/42' });
  });

  it('missing SteamAppId → null', () => {
    expect(steamForceInputPlan({}, 'linux')).toBeNull();
  });

  it('blank SteamAppId → null', () => {
    expect(steamForceInputPlan({ SteamAppId: '' }, 'linux')).toBeNull();
  });

  it('non-numeric SteamAppId → null', () => {
    expect(steamForceInputPlan({ SteamAppId: 'abc123' }, 'linux')).toBeNull();
  });

  it('non-linux platform → null even with a valid SteamAppId (mutation check: dropping the platform guard must fail this)', () => {
    expect(steamForceInputPlan({ SteamAppId: '3219050300' }, 'win32')).toBeNull();
    expect(steamForceInputPlan({ SteamAppId: '3219050300' }, 'darwin')).toBeNull();
  });
});

describe('STEAM_FORCE_INPUT_RELEASE_URL', () => {
  it('is the appId-0 release url', () => {
    expect(STEAM_FORCE_INPUT_RELEASE_URL).toBe('steam://forceinputappid/0');
  });
});

describe('writeSteamPipe', () => {
  const url = 'steam://forceinputappid/769';
  const fakeFs = (fifo = true) => ({
    open: vi.fn(() => 7),
    isFifo: vi.fn(() => fifo),
    write: vi.fn(),
    close: vi.fn(),
  });

  it('writes the line steam -ifrunning would, to the pipe in the home directory', () => {
    const fs = fakeFs();
    writeSteamPipe(url, '/home/deck', fs);
    expect(fs.open).toHaveBeenCalledWith('/home/deck/.steam/steam.pipe');
    expect(fs.write).toHaveBeenCalledWith(7, "'/home/deck/.steam/root/ubuntu12_32/steam' '-ifrunning' 'steam://forceinputappid/769'\n");
    expect(fs.close).toHaveBeenCalledWith(7);
  });

  it('writes nothing to something that is not a pipe, and closes it', () => {
    const fs = fakeFs(false);
    expect(() => writeSteamPipe(url, '/home/deck', fs)).toThrow(/not a pipe/);
    expect(fs.write).not.toHaveBeenCalled();
    expect(fs.close).toHaveBeenCalledWith(7);
  });

  it('refuses a URL or a home it cannot quote, without opening anything', () => {
    const fs = fakeFs();
    expect(() => writeSteamPipe("steam://x' 'y", '/home/deck', fs)).toThrow();
    expect(() => writeSteamPipe(url, "/home/o'neil", fs)).toThrow();
    expect(fs.open).not.toHaveBeenCalled();
  });

  it('throws when the pipe is missing, so the command can take over', () => {
    expect(() => writeSteamPipe(url, '/nonexistent-home-for-this-test')).toThrow(/ENOENT/);
  });
});

describe('forceSteamInput', () => {
  const target = { url: 'steam://forceinputappid/3219050300' };

  it('uses the pipe when it works, and never starts the command', async () => {
    const exec = vi.fn().mockResolvedValue(undefined);
    const writePipe = vi.fn();
    await expect(forceSteamInput(target, { exec, writePipe })).resolves.toEqual({ ok: true, via: 'steam-pipe' });
    expect(writePipe).toHaveBeenCalledWith(target.url);
    expect(exec).not.toHaveBeenCalled();
  });

  it('falls back to the command when the pipe fails', async () => {
    const exec = vi.fn().mockResolvedValue(undefined);
    const writePipe = vi.fn(() => { throw new Error('ENXIO'); });
    await expect(forceSteamInput(target, { exec, writePipe })).resolves.toEqual({ ok: true, via: 'steam-cli' });
    expect(exec).toHaveBeenCalledWith('steam', ['-ifrunning', target.url]);
  });

  it('succeeds via steam-cli, calling exec with the exact documented args', async () => {
    const exec = vi.fn().mockResolvedValue(undefined);
    const result = await forceSteamInput(target, { exec });
    expect(exec).toHaveBeenCalledWith('steam', ['-ifrunning', 'steam://forceinputappid/3219050300']);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: true, via: 'steam-cli' });
  });

  it('falls back to openExternal when exec rejects (e.g. steam not on PATH)', async () => {
    const exec = vi.fn().mockRejectedValue(new Error('ENOENT'));
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const result = await forceSteamInput(target, { exec, openExternal });
    expect(openExternal).toHaveBeenCalledWith(target.url);
    expect(result).toEqual({ ok: true, via: 'open-external' });
  });

  it('both exec and openExternal failing → ok:false, via:none, never throws', async () => {
    const exec = vi.fn().mockRejectedValue(new Error('ENOENT'));
    const openExternal = vi.fn().mockRejectedValue(new Error('no handler registered'));
    await expect(forceSteamInput(target, { exec, openExternal })).resolves.toEqual(
      expect.objectContaining({ ok: false, via: 'none' }),
    );
  });

  it('exec fails and no openExternal provided → ok:false, via:none, never throws', async () => {
    const exec = vi.fn().mockRejectedValue(new Error('ENOENT'));
    await expect(forceSteamInput(target, { exec })).resolves.toEqual(
      expect.objectContaining({ ok: false, via: 'none' }),
    );
  });

  it('with no deps at all, a failing default exec still resolves rather than throwing', async () => {
    // Exercises the real defaultExec path (no injected exec) against a binary that will not exist
    // in CI/dev — this only proves the promise settles, not which `via` it settles as.
    const result = await forceSteamInput({ url: 'steam://forceinputappid/1' });
    expect(result.ok).toBe(false);
    expect(result.via).toBe('none');
  });
});

describe('createFocusRefireThrottle', () => {
  it('allows the first fire immediately', () => {
    const throttle = createFocusRefireThrottle(() => 0);
    expect(throttle.tryFire()).toBe(true);
  });

  it('blocks a second fire inside the window, allows one after it elapses', () => {
    let now = 0;
    const throttle = createFocusRefireThrottle(() => now, 5000);
    expect(throttle.tryFire()).toBe(true);
    now = 4999;
    expect(throttle.tryFire()).toBe(false);
    now = 5000;
    expect(throttle.tryFire()).toBe(true);
  });

  it('works with real fake timers (vi.useFakeTimers)', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const throttle = createFocusRefireThrottle(Date.now, 5000);
      expect(throttle.tryFire()).toBe(true);
      vi.advanceTimersByTime(2000);
      expect(throttle.tryFire()).toBe(false);
      vi.advanceTimersByTime(3000);
      expect(throttle.tryFire()).toBe(true);
      vi.advanceTimersByTime(4999);
      expect(throttle.tryFire()).toBe(false);
      vi.advanceTimersByTime(1);
      expect(throttle.tryFire()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('otherSteamGameRunning', () => {
  const reaper = (id: string) => ['/home/deck/.local/share/Steam/steamrt64/reaper', 'SteamLaunch', `AppId=${id}`, '--', '/x'];
  it('ignores Loadkit itself and finds any other Steam game', () => {
    expect(otherSteamGameRunning('3219050300', [reaper('3219050300'), ['bash']])).toBe(false);
    expect(otherSteamGameRunning('3219050300', [reaper('3219050300'), reaper('70')])).toBe(true);
    expect(otherSteamGameRunning('3219050300', [['steam-launch-wrapper', '--', 'reaper', 'SteamLaunch', 'AppId=70']])).toBe(true);
    expect(otherSteamGameRunning('3219050300', [['grep', 'reaper SteamLaunch AppId=70']])).toBe(false);
  });
});

describe('createSteamInputArbiter', () => {
  function setup(game = false) {
    let now = 0;
    const calls: string[] = [];
    let running = game;
    const timers: (() => void)[] = [];
    const arbiter = createSteamInputArbiter({
      force: () => calls.push('force'),
      release: () => calls.push('release'),
      otherGameRunning: async () => running,
      now: () => now,
      later: (fn) => timers.push(fn),
    });
    const tick = async () => { const fn = timers.shift(); fn?.(); await new Promise((r) => setTimeout(r, 0)); };
    return { arbiter, calls, timers, tick, setGame: (v: boolean) => (running = v), advance: (ms: number) => (now += ms) };
  }
  it('does not re-pin in the seconds before Steam shows the launched game, then re-pins once it never did', async () => {
    const t = setup();
    await t.arbiter.focused();
    t.arbiter.gameLaunching();
    t.advance(100);
    await t.arbiter.focused(); // e.g. a Steam prompt closing hands focus back
    expect(t.calls).toEqual(['force', 'release']);
    t.advance(30_000);
    await t.tick();
    expect(t.calls).toEqual(['force', 'release', 'force']);
  });
  it('takes the pad back at once when the launch failed', async () => {
    const t = setup();
    await t.arbiter.focused();
    t.arbiter.gameLaunching();
    await t.arbiter.launchFailed();
    expect(t.calls).toEqual(['force', 'release', 'force']);
  });
  it('never grabs while another Steam game runs, and lets go if it was holding', async () => {
    const t = setup();
    await t.arbiter.focused();
    t.setGame(true);
    t.advance(10_000);
    await t.arbiter.focused();
    await t.arbiter.focused();
    expect(t.calls).toEqual(['force', 'release']);
    t.setGame(false);
    await t.arbiter.focused();
    expect(t.calls.at(-1)).toBe('force');
  });
  it('releases before Loadkit starts a game and sends nothing twice', async () => {
    const t = setup();
    await t.arbiter.focused();
    t.arbiter.gameLaunching();
    t.arbiter.gameLaunching();
    expect(t.calls).toEqual(['force', 'release']);
  });
  it('refreshes a held pin on focus at most every 5 s', async () => {
    const t = setup();
    await t.arbiter.focused();
    t.advance(1000);
    await t.arbiter.focused();
    t.advance(5000);
    await t.arbiter.focused();
    expect(t.calls).toEqual(['force', 'force']);
  });
  it('drops a focus whose process scan finished after a launch began', async () => {
    let finish: (v: boolean) => void = () => {};
    const calls: string[] = [];
    const arbiter = createSteamInputArbiter({
      force: () => calls.push('force'),
      release: () => calls.push('release'),
      otherGameRunning: () => new Promise((r) => (finish = r)),
    });
    const pending = arbiter.focused();
    arbiter.gameLaunching();
    finish(false);
    await pending;
    expect(calls).toEqual([]);
    expect(arbiter.holding()).toBe(false);
  });
});

describe('createSteamInputArbiter after a game', () => {
  it('takes the pad back once the other game has ended, without another focus event', async () => {
    const calls: string[] = [];
    let running = true;
    const timers: (() => void)[] = [];
    const arbiter = createSteamInputArbiter({
      force: () => calls.push('force'),
      release: () => calls.push('release'),
      otherGameRunning: async () => running,
      later: (fn) => timers.push(fn),
    });
    await arbiter.focused();
    expect(calls).toEqual([]);
    timers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual([]);
    running = false;
    timers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(['force']);
    expect(timers).toHaveLength(0);
  });
  it('stops re-checking once a newer launch supersedes it', async () => {
    const calls: string[] = [];
    const timers: (() => void)[] = [];
    const arbiter = createSteamInputArbiter({
      force: () => calls.push('force'),
      release: () => calls.push('release'),
      otherGameRunning: async () => true,
      later: (fn) => timers.push(fn),
    });
    await arbiter.focused();
    arbiter.gameLaunching();
    timers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(timers).toHaveLength(0);
    expect(calls).toEqual([]);
  });
});

describe('releaseSteamInputBeforeExit', () => {
  it('runs steam -ifrunning with the release url and returns only once it has finished', () => {
    const order: string[] = [];
    const spawnSync = vi.fn((file: string, args: string[], opts: { stdio: string; killSignal: string }) => {
      order.push(`${file} ${args.join(' ')}`);
      // Piped stdio would make spawnSync wait on whatever the steam script leaves running.
      expect(opts.stdio).toBe('ignore');
      expect(opts.killSignal).toBe('SIGKILL');
      return { status: 0 };
    });
    const result = releaseSteamInputBeforeExit({ spawnSync, now: () => 0 });
    order.push('returned');
    // Synchronous on purpose: the quit must not close Loadkit's window until steam has handed it over.
    expect(order).toEqual([`steam -ifrunning ${STEAM_FORCE_INPUT_RELEASE_URL}`, 'returned']);
    expect(result).toEqual({ ok: true, ms: 0 });
  });

  it('caps the wait so a stuck steam cannot hold the quit', () => {
    const spawnSync = vi.fn((_f: string, _a: string[], opts: { timeout: number }) => {
      expect(opts.timeout).toBeGreaterThan(0);
      expect(opts.timeout).toBeLessThanOrEqual(4000);
      return { status: null, signal: 'SIGKILL' as const, error: Object.assign(new Error('spawnSync steam ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
    });
    let t = 0;
    const result = releaseSteamInputBeforeExit({ spawnSync, now: () => (t += 4000) - 4000 });
    expect(result.ok).toBe(false);
    expect(result.ms).toBe(4000);
    expect(result.error).toContain('ETIMEDOUT');
  });

  it('reports a nonzero exit or a missing steam binary as not ok, and never throws', () => {
    expect(releaseSteamInputBeforeExit({ spawnSync: () => ({ status: 1 }), now: () => 0 })).toEqual({ ok: false, ms: 0, error: 'steam exited 1' });
    expect(releaseSteamInputBeforeExit({ spawnSync: () => ({ status: null, error: new Error('spawnSync steam ENOENT') }), now: () => 0 }).error).toContain('ENOENT');
    expect(releaseSteamInputBeforeExit({ spawnSync: () => { throw new Error('boom'); }, now: () => 0 })).toEqual({ ok: false, ms: 0, error: 'Error: boom' });
  });
});

describe('createSteamInputArbiter on quit', () => {
  it('never pins again once exiting, not even from a focus check already in flight', async () => {
    const calls: string[] = [];
    const timers: (() => void)[] = [];
    let release: ((v: boolean) => void) | undefined;
    const arbiter = createSteamInputArbiter({
      force: () => calls.push('force'),
      release: () => calls.push('release'),
      // The first check stays pending until after exiting(); later ones answer at once.
      otherGameRunning: () => (release ? Promise.resolve(false) : new Promise<boolean>((r) => { release = r; })),
      now: () => 0,
      later: (fn) => timers.push(fn),
    });
    const inFlight = arbiter.focused(); // e.g. back from the Steam overlay just before Quit
    arbiter.exiting();
    release?.(false);
    await inFlight;
    await arbiter.focused();
    await arbiter.launchFailed();
    timers.forEach((fn) => fn());
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual([]);
    expect(arbiter.holding()).toBe(false);
  });
});

describe('createSteamInputArbiter and the focused app', () => {
  function setup() {
    let running = false;
    const calls: string[] = [];
    const arbiter = createSteamInputArbiter({
      force: () => { calls.push('force'); },
      pinTo: (app) => { calls.push(`pin ${app}`); },
      release: () => { calls.push('release'); },
      otherGameRunning: async () => running,
      ownApp: () => '3219050300',
      now: () => 0,
      later: () => undefined,
    });
    return { arbiter, calls, setGame: (v: boolean) => (running = v) };
  }

  it("pins to Steam's UI while its menu is up and back to Loadkit when it closes", async () => {
    const t = setup();
    await t.arbiter.focused();
    await t.arbiter.focusedApp('769');
    await t.arbiter.focusedApp('3219050300');
    expect(t.calls).toEqual(['force', 'pin 769', 'force']);
  });

  it("keeps the pin on Steam's UI when Loadkit's window gets focus around the menu", async () => {
    const t = setup();
    await t.arbiter.focused();
    await t.arbiter.focusedApp('769');
    t.calls.length = 0;
    await t.arbiter.focused();
    expect(t.calls.filter((c) => c === 'force')).toEqual([]);
  });

  it('does nothing when Loadkit is not holding the pin: Steam handles its own menu over a game', async () => {
    const t = setup();
    await t.arbiter.focusedApp('769');
    await t.arbiter.focusedApp('70');
    expect(t.calls).toEqual([]);
  });

  it('gives another app its own controls before releasing, since a bare release changes nothing until the next focus change', async () => {
    const t = setup();
    await t.arbiter.focused();
    await t.arbiter.focusedApp('769');
    t.calls.length = 0;
    await t.arbiter.focusedApp('70');
    expect(t.calls).toEqual(['pin 70', 'release']);
    expect(t.arbiter.holding()).toBe(false);
    await t.arbiter.focusedApp('769');
    expect(t.calls).toEqual(['pin 70', 'release']);
  });

  it('waits for the pin to be handed over before releasing', async () => {
    const calls: string[] = [];
    let finishPin = () => {};
    const arbiter = createSteamInputArbiter({
      force: () => { calls.push('force'); },
      pinTo: (app) => { calls.push(`pin ${app}`); return new Promise<void>((r) => { finishPin = r; }); },
      release: () => { calls.push('release'); },
      otherGameRunning: async () => false,
      ownApp: () => '3219050300',
      now: () => 0,
    });
    await arbiter.focused();
    const moved = arbiter.focusedApp('70');
    expect(calls).toEqual(['force', 'pin 70']);
    finishPin();
    await moved;
    expect(calls).toEqual(['force', 'pin 70', 'release']);
  });

  it('does not touch the pin when Loadkit stays in front, or while it is quitting', async () => {
    const t = setup();
    await t.arbiter.focused();
    await t.arbiter.focusedApp('3219050300');
    t.arbiter.exiting();
    await t.arbiter.focusedApp('769');
    expect(t.calls).toEqual(['force']);
  });
});

describe('createSteamInputArbiter taking over from the engine', () => {
  it('lets go of a pin it did not set itself, and stops checking once it hands over', async () => {
    const calls: string[] = [];
    const timers: (() => void)[] = [];
    let running = true;
    const arbiter = createSteamInputArbiter({
      force: () => calls.push('force'), release: () => calls.push('release'),
      otherGameRunning: async () => running, later: (fn) => timers.push(fn),
    });
    arbiter.adopt(true);
    await arbiter.focused();
    expect(calls).toEqual(['release']);
    arbiter.adopt(false);
    running = false;
    timers.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(['release']);
  });
});
