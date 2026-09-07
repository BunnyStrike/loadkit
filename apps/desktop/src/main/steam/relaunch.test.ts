import { describe, it, expect, vi } from 'vitest';
import {
  RELAUNCH_MAX_WAIT_S, RELAUNCH_SETTLE_S, scheduleSteamRelaunch, steamRelaunchCommands,
  steamRelaunchScript, steamRunGameUrl, type RelaunchChild,
} from './relaunch';

type Spawn = (file: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => RelaunchChild;

describe('steamRunGameUrl', () => {
  it('builds the rungameid URL for a numeric Steam app id', () => {
    expect(steamRunGameUrl('3219050300')).toBe('steam://rungameid/3219050300');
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
    expect(s).toContain(`sleep ${RELAUNCH_SETTLE_S}; exec steam -ifrunning "steam://rungameid/3219050300"`);
  });

  // The first hardware run: the app took >30 s to exit, a fixed 5 s sleep fired on a live app,
  // Steam just focused it. The wait cap must be well past that.
  it('waits far longer than the observed ~30 s exit before giving up', () => {
    expect(RELAUNCH_MAX_WAIT_S).toBeGreaterThanOrEqual(90);
    expect(RELAUNCH_SETTLE_S).toBeGreaterThanOrEqual(1);
  });

  it('applies the settle after the wait, never instead of it', () => {
    const s = steamRelaunchScript('1', 1, { maxWaitSeconds: 3, settleSeconds: 0 })!;
    expect(s).toMatch(/while .* \[ \$i -lt 3 \]; do sleep 1; i=\$\(\(i\+1\)\); done; sleep 0; exec steam/);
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
  const deps = (spawn: Spawn, log = vi.fn()) => ({ spawn, pid: 4016, now: () => 1788821816000, log });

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

  it('spawns nothing for a bad id', () => {
    const spawn = vi.fn();
    expect(scheduleSteamRelaunch('bad', deps(spawn))).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });
});
