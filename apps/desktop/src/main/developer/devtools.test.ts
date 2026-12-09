import { describe, it, expect } from 'vitest';
import { devtoolsSwitches, tunnelCommand, diagnosticsDeveloperFields } from './devtools';
import { toolsOff, type DeveloperFile } from './store';

const f = (over: Partial<DeveloperFile>): DeveloperFile => ({ unlocked: true, devtools: false, history: [], tools: toolsOff(), ...over });

describe('devtoolsSwitches', () => {
  it('truth table: devtools x keepUntil missing/past/future', () => {
    const NOW = 1000;
    expect(devtoolsSwitches(f({ devtools: true, relaunchKeepUntil: 2000 }), NOW)).toEqual([['remote-debugging-port', '9222']]);
    expect(devtoolsSwitches(f({ devtools: true, relaunchKeepUntil: 500 }), NOW)).toEqual([]);
    expect(devtoolsSwitches(f({ devtools: true, relaunchKeepUntil: 1000 }), NOW)).toEqual([]);
    expect(devtoolsSwitches(f({ devtools: true }), NOW)).toEqual([]);
    expect(devtoolsSwitches(f({ devtools: false, relaunchKeepUntil: 2000 }), NOW)).toEqual([]);
    expect(devtoolsSwitches(f({ devtools: false }), NOW)).toEqual([]);
  });
  it('the only switch is the port: no remote-debugging-address, so Chromium binds 127.0.0.1', () => {
    const s = devtoolsSwitches(f({ devtools: true, relaunchKeepUntil: 2000 }), 0);
    expect(s.map(([k]) => k)).toEqual(['remote-debugging-port']);
  });
});

describe('helpers', () => {
  it('tunnel command forwards 9222 to localhost over port 2222', () => {
    expect(tunnelCommand('deck', '192.168.1.20')).toBe('ssh -p 2222 -L 9222:127.0.0.1:9222 deck@192.168.1.20');
  });
  it('the diagnostics snapshot gets developerAccess and nothing else', () => {
    expect(diagnosticsDeveloperFields(true)).toEqual({ developerAccess: true });
    expect(diagnosticsDeveloperFields(false)).toEqual({ developerAccess: false });
  });
});

import { vi } from 'vitest';
import { createDevtoolsRelaunch, startupSwitches } from './devtools';
import { relaunchTarget, type RelaunchTarget } from '../steam/relaunch-target';

describe('createDevtoolsRelaunch', () => {
  const mk = (steamAppId: string | null, scheduled: boolean) => {
    const calls: string[] = [];
    const run = createDevtoolsRelaunch({
      target: () => ({ steamAppId, args: [], env: {} }), scheduleSteam: vi.fn((id: string) => { calls.push(`steam:${id}`); return scheduled; }),
      releaseLock: () => calls.push('release'), relaunch: () => calls.push('relaunch'), quit: () => calls.push('quit'),
      log: () => undefined,
    });
    return { run, calls };
  };
  // A mod's Steam tile starts Loadkit with --play-mod, and Steam's SteamAppId is then that tile's (steam/relaunch-target.ts).
  const APPIMAGE = '/home/deck/Applications/Loadkit-x86_64.AppImage';
  const fromModTile = (selfAppId: string | null) => {
    const calls: string[] = [];
    const relaunched: RelaunchTarget[] = [];
    const run = createDevtoolsRelaunch({
      target: () => relaunchTarget({ platform: 'linux', argv: [APPIMAGE, '--play-mod=they-hunger', '--no-sandbox'], env: { SteamAppId: '2899384832', HOME: '/home/deck' }, selfAppId: () => selfAppId }),
      scheduleSteam: (id) => { calls.push(`steam:${id}`); return true; },
      releaseLock: () => calls.push('release'), relaunch: (t) => { calls.push('relaunch'); relaunched.push(t); }, quit: () => calls.push('quit'),
      log: () => undefined,
    });
    return { run, calls, relaunched };
  };
  it('started from a mod tile: Steam relaunches through Loadkit’s own tile, never the mod’s', () => {
    const { run, calls } = fromModTile('3219050300');
    run();
    expect(calls).toEqual(['steam:3219050300', 'quit']);
  });
  it('started from a mod tile with no Loadkit tile: relaunches itself, without --play-mod or the mod tile’s id', () => {
    const { run, calls, relaunched } = fromModTile(null);
    run();
    expect(calls).toEqual(['release', 'relaunch', 'quit']);
    expect(relaunched[0].args).toEqual(['--no-sandbox']);
    expect(relaunched[0].env).toEqual({ HOME: '/home/deck' });
  });
  it('not launched by Steam: releases the lock, self-relaunches, then quits (never app.exit)', () => {
    const { run, calls } = mk(null, false);
    run();
    expect(calls).toEqual(['release', 'relaunch', 'quit']);
  });
  it('launched by Steam and scheduled: Steam relaunches, no self-relaunch', () => {
    const { run, calls } = mk('123', true);
    run();
    expect(calls).toEqual(['steam:123', 'quit']);
  });
  it('launched by Steam but scheduling failed: falls back to self-relaunch', () => {
    const { run, calls } = mk('123', false);
    run();
    expect(calls).toEqual(['steam:123', 'release', 'relaunch', 'quit']);
  });
});

describe('startupSwitches', () => {
  const file = f({ devtools: true, relaunchKeepUntil: 2000 });
  it('applies the switch only when the unit is active', () => {
    const exec = vi.fn(() => 'active\n');
    expect(startupSwitches(file, 1000, exec)).toEqual({ switches: [['remote-debugging-port', '9222']], live: true });
    expect(exec).toHaveBeenCalledWith('systemctl', ['--user', 'is-active', 'loadkit-dev-ssh'], { timeout: 2000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  });
  it('inactive or failing check: no switch, not live', () => {
    expect(startupSwitches(file, 1000, () => 'inactive\n').live).toBe(false);
    expect(startupSwitches(file, 1000, () => { throw new Error('exit 3'); })).toEqual({ switches: [], live: false });
  });
  it('does not even ask when the file does not call for DevTools', () => {
    const exec = vi.fn(() => 'active');
    expect(startupSwitches(f({}), 1000, exec).live).toBe(false);
    expect(exec).not.toHaveBeenCalled();
  });
});

import { onBeforeQuit } from './devtools';
describe('onBeforeQuit', () => {
  it('stops the unit on a normal quit and keeps it during a DevTools relaunch', () => {
    const ssh = { stop: vi.fn(async () => undefined) };
    onBeforeQuit({ stopPairing: vi.fn(), keepsUnitOnQuit: () => false }, ssh);
    expect(ssh.stop).toHaveBeenCalledWith('quit');
    const ssh2 = { stop: vi.fn(async () => undefined) };
    const pairing = vi.fn();
    onBeforeQuit({ stopPairing: pairing, keepsUnitOnQuit: () => true }, ssh2);
    expect(pairing).toHaveBeenCalled();
    expect(ssh2.stop).not.toHaveBeenCalled();
  });
});

import { runDeveloperStartup } from './devtools';
describe('runDeveloperStartup', () => {
  const mk = (file: DeveloperFile, active = true) => {
    const writes: unknown[] = []; const switches: string[][] = [];
    const r = runDeveloperStartup({
      readFile: () => file, now: () => 1000, execFileSync: () => (active ? 'active' : 'inactive'),
      appendSwitch: (n, v) => switches.push([n, v]), writeFile: p => writes.push(p), warn: () => undefined,
    });
    return { r, writes, switches };
  };
  it('applies the switch, clears the one-shot keep time and records live', () => {
    const m = mk(f({ devtools: true, relaunchKeepUntil: 2000 }));
    expect(m.switches).toEqual([['remote-debugging-port', '9222']]);
    expect(m.writes).toEqual([{ relaunchKeepUntil: undefined, devtools: true }]);
    expect(m.r.live).toBe(true);
  });
  it('a read failure warns and changes nothing', () => {
    const warn = vi.fn();
    const r = runDeveloperStartup({ readFile: () => { throw new Error('x'); }, now: () => 1, execFileSync: () => '', appendSwitch: vi.fn(), writeFile: vi.fn(), warn });
    expect(r).toEqual({ file: undefined, live: false });
    expect(warn).toHaveBeenCalled();
  });
});
