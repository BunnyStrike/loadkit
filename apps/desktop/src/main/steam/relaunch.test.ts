import { describe, it, expect, vi } from 'vitest';
import {
  RELAUNCH_MAX_WAIT_S, RELAUNCH_SETTLE_S, envSetenvArgs, scheduleSteamRelaunch, steamNonSteamGameId,
  steamRelaunchCommands, steamRelaunchScript, steamRunGameUrl, type RelaunchChild,
} from './relaunch';

/** The Steam Machine's own journal, while Steam launched this very shortcut:
 *  `Adding process 6194 for gameID 13825715762712543232`. That is the number rungameid must
 *  carry — the 32-bit app id addresses a different thing entirely. */
const LOADKIT_APP_ID = '3219050300';
const LOADKIT_GAME_ID = '13825715762712543232';

type Spawn = (file: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => RelaunchChild;

describe('steamNonSteamGameId', () => {
  // The relaunch silently did nothing for four releases because rungameid was given the 32-bit
  // app id. This is the exact value Steam logged for this shortcut on hardware.
  it('matches the gameID Steam itself logged for this shortcut', () => {
    expect(steamNonSteamGameId(LOADKIT_APP_ID)).toBe(LOADKIT_GAME_ID);
  });

  it('is (appId << 32) | 0x02000000, computed without floating-point loss', () => {
    const id = steamNonSteamGameId(LOADKIT_APP_ID)!;
    expect(BigInt(id)).toBe((BigInt(LOADKIT_APP_ID) << 32n) | 0x02000000n);
    // Past Number.MAX_SAFE_INTEGER — a Number-based implementation would round and be wrong.
    expect(BigInt(id) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(id).not.toContain('e+');
  });

  it.each(['', 'abc', '12 34', '123;rm -rf /', '$(id)', '0', '4294967296', '1'.repeat(11)])('refuses %j', (bad) => {
    expect(steamNonSteamGameId(bad)).toBeNull();
  });
});

describe('steamRunGameUrl', () => {
  it('addresses the 64-bit game id, NOT the 32-bit app id', () => {
    expect(steamRunGameUrl(LOADKIT_APP_ID)).toBe(`steam://rungameid/${LOADKIT_GAME_ID}`);
    expect(steamRunGameUrl(LOADKIT_APP_ID)).not.toContain(LOADKIT_APP_ID);
  });

  it.each(['', 'abc', '12 34', '123;rm -rf /', '$(id)', '1'.repeat(21)])('refuses %j', (bad) => {
    expect(steamRunGameUrl(bad)).toBeNull();
  });
});

describe('steamRelaunchScript', () => {
  it('waits for our pid AND any Loadkit process to be gone, settles, then execs steam -ifrunning', () => {
    const s = steamRelaunchScript('3219050300', 4016)!;
    expect(s).toContain('kill -0 4016 2>/dev/null || pgrep -x Loadkit');
    expect(s).toContain(`[ $i -lt ${RELAUNCH_MAX_WAIT_S} ]`);
    expect(s).toContain(`sleep ${RELAUNCH_SETTLE_S}; exec steam -ifrunning "steam://rungameid/${LOADKIT_GAME_ID}"`);
  });

  // First hardware run: the app took >30 s to exit and a fixed 5 s sleep fired on a live app.
  // Second run: it never exited at all. The cap must clear a healthy exit (the in-app watchdog
  // ends one at 10 s) and still be short enough that a black screen is not "forever".
  it('caps the wait past the in-app exit watchdog but well under the old two minutes', () => {
    expect(RELAUNCH_MAX_WAIT_S).toBeGreaterThanOrEqual(30);
    expect(RELAUNCH_MAX_WAIT_S).toBeLessThanOrEqual(60);
    expect(RELAUNCH_SETTLE_S).toBeGreaterThanOrEqual(1);
  });

  it('kills whatever is still running after the cap — our pid and the exact process name — before asking Steam', () => {
    const s = steamRelaunchScript('3219050300', 4016)!;
    const kill = s.indexOf('kill -KILL 4016 2>/dev/null; pkill -KILL -x Loadkit 2>/dev/null; sleep 2; fi;');
    expect(kill).toBeGreaterThan(s.indexOf('done; '));
    expect(kill).toBeLessThan(s.indexOf('exec steam -ifrunning'));
    // Only after the wait found something alive — never unconditionally.
    expect(s).toMatch(/done; if kill -0 4016 2>\/dev\/null \|\| pgrep -x Loadkit >\/dev\/null 2>&1; then kill -KILL/);
    expect(s).not.toContain('pkill -f');
  });

  it('applies the settle after the wait (and any kill), never instead of it', () => {
    const s = steamRelaunchScript('1', 1, { maxWaitSeconds: 3, settleSeconds: 0 })!;
    expect(s).toMatch(/while .* \[ \$i -lt 3 \]; do sleep 1; i=\$\(\(i\+1\)\); done; if .*; fi; sleep 0; exec steam/);
  });

  it('refuses a bad id or pid, and strips anything odd from the process name', () => {
    expect(steamRelaunchScript('nope', 1)).toBeNull();
    expect(steamRelaunchScript('1', 0)).toBeNull();
    expect(steamRelaunchScript('1', 1.5)).toBeNull();
    expect(steamRelaunchScript('1', 1, { processName: 'Load kit; rm' })).toContain('pgrep -x Loadkitrm ');
  });
});

describe('steamRelaunchCommands', () => {
  it('prefers a transient user service (outside the Steam launch tree), with a detached shell as fallback', () => {
    const c = steamRelaunchCommands('3219050300', 4016, '1788821816000')!;
    expect(c.primary.file).toBe('systemd-run');
    expect(c.primary.args.slice(0, 4)).toEqual(['--user', '--collect', '--quiet', '--unit=loadkit-relaunch-1788821816000']);
    expect(c.primary.args.slice(4, 6)).toEqual(['/bin/sh', '-c']);
    expect(c.fallback).toEqual({ file: 'sh', args: ['-c', c.primary.args[6]] });
  });

  it('returns null for an id that must not reach a shell', () => {
    expect(steamRelaunchCommands('nope', 1, 'x')).toBeNull();
  });
});

function fakeChild() {
  const handlers = new Map<string, (arg: unknown) => void>();
  const child = {
    unref: vi.fn(),
    on: (e: 'error' | 'exit', cb: (arg: unknown) => void) => { handlers.set(e, cb); return undefined; },
    fire: (e: 'error' | 'exit', arg: unknown) => handlers.get(e)?.(arg),
  };
  return child;
}

describe('scheduleSteamRelaunch', () => {
  const env = { HOME: '/home/deck', XDG_RUNTIME_DIR: '/run/user/1000', DISPLAY: ':1',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus', SteamAppId: '3219050300', PWD: '/nope' };
  const deps = (spawn: Spawn, log = vi.fn()) => ({ spawn, pid: 4016, now: () => 1788821816000, log, env });

  it('starts the systemd transient service detached and unref\'d, and does not start the fallback when it exits 0', () => {
    const child = fakeChild();
    const spawn = vi.fn<Spawn>(() => child);
    const log = vi.fn();
    expect(scheduleSteamRelaunch('3219050300', deps(spawn, log))).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0][0]).toBe('systemd-run');
    expect(spawn.mock.calls[0][2]).toEqual({ detached: true, stdio: 'ignore' });
    expect(child.unref).toHaveBeenCalledTimes(1);
    child.fire('exit', 0);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.join(' ')).toMatch(/transient user service/);
  });

  it('falls back to the detached shell when systemd-run exits non-zero (no user manager / D-Bus refused)', () => {
    const child = fakeChild();
    const fallback = fakeChild();
    const spawn = vi.fn((file: string) => (file === 'systemd-run' ? child : fallback));
    const log = vi.fn();
    expect(scheduleSteamRelaunch('3219050300', deps(spawn, log))).toBe(true);
    child.fire('exit', 1);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[1][0]).toBe('sh');
    expect(fallback.unref).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.join(' ')).toMatch(/exited 1; using a detached shell/);
  });

  it('falls back when systemd-run cannot be started at all (ENOENT), exactly once', () => {
    const child = fakeChild();
    const fallback = fakeChild();
    const spawn = vi.fn((file: string) => (file === 'systemd-run' ? child : fallback));
    expect(scheduleSteamRelaunch('3219050300', deps(spawn))).toBe(true);
    child.fire('error', new Error('spawn systemd-run ENOENT'));
    child.fire('exit', 1); // Node emits both for a failed spawn; the fallback must not run twice
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[1][0]).toBe('sh');
  });

  it('falls back when spawn itself throws synchronously', () => {
    const fallback = fakeChild();
    const spawn = vi.fn((file: string) => { if (file === 'systemd-run') throw new Error('EACCES'); return fallback; });
    expect(scheduleSteamRelaunch('3219050300', deps(spawn))).toBe(true);
    expect(spawn.mock.calls[1][0]).toBe('sh');
  });

  it('never throws: when both ways fail it reports false and the update still applies on quit', () => {
    const spawn = vi.fn(() => { throw new Error('ENOENT'); });
    expect(scheduleSteamRelaunch('3219050300', deps(spawn))).toBe(false);
  });

  it('forwards the app environment into the systemd unit so steam can reach the running Steam', () => {
    const child = fakeChild();
    const spawn = vi.fn<Spawn>(() => child);
    scheduleSteamRelaunch('3219050300', deps(spawn));
    const args = spawn.mock.calls[0][1];
    expect(args).toContain('--setenv=HOME=/home/deck');
    expect(args).toContain('--setenv=XDG_RUNTIME_DIR=/run/user/1000');
    expect(args).toContain('--setenv=DISPLAY=:1');
    expect(args).toContain('--setenv=DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus');
    expect(args).toContain('--setenv=SteamAppId=3219050300');
    // Every --setenv precedes the command it sets the environment for.
    const firstSh = args.indexOf('/bin/sh');
    expect(args.every((a, i) => (a.startsWith('--setenv=') ? i < firstSh : true))).toBe(true);
    // A non-forwarded var is not leaked into the unit.
    expect(args.join(' ')).not.toContain('PWD=');
  });

  it('spawns nothing for a bad id', () => {
    const spawn = vi.fn();
    expect(scheduleSteamRelaunch('bad', deps(spawn))).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('envSetenvArgs', () => {
  it('forwards only present keys, in the fixed order then sorted prefix matches, values verbatim', () => {
    const args = envSetenvArgs({
      HOME: '/home/deck', DISPLAY: ':1', PATH: undefined,
      STEAM_RUNTIME: '1', STEAM_COMPAT_DATA_PATH: '/x=y', SDL_GAMECONTROLLERCONFIG: 'a,b=c',
      IRRELEVANT: 'skip',
    });
    expect(args).toEqual([
      '--setenv=HOME=/home/deck',
      '--setenv=DISPLAY=:1',
      // prefix matches, sorted:
      '--setenv=SDL_GAMECONTROLLERCONFIG=a,b=c',
      '--setenv=STEAM_COMPAT_DATA_PATH=/x=y',
      '--setenv=STEAM_RUNTIME=1',
    ]);
    // undefined PATH skipped, unrelated key not forwarded
    expect(args.some((a) => a.startsWith('--setenv=PATH='))).toBe(false);
    expect(args.join(' ')).not.toContain('IRRELEVANT');
  });

  it('returns nothing for an empty environment', () => {
    expect(envSetenvArgs({})).toEqual([]);
  });
});
