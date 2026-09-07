import { describe, it, expect, vi } from 'vitest';
import { STEAM_RELAUNCH_DELAY_S, scheduleSteamRelaunch, steamRelaunchCommand, steamRunGameUrl } from './relaunch';

describe('steamRunGameUrl', () => {
  it('builds the rungameid URL for a numeric Steam app id', () => {
    expect(steamRunGameUrl('3219050300')).toBe('steam://rungameid/3219050300');
  });

  it.each(['', 'abc', '12 34', '123;rm -rf /', '$(id)', '1'.repeat(21)])('refuses %j', (bad) => {
    expect(steamRunGameUrl(bad)).toBeNull();
  });
});

describe('steamRelaunchCommand', () => {
  it('sleeps, then execs steam -ifrunning with the URL, in a shell that is replaced by steam', () => {
    expect(steamRelaunchCommand('3219050300')).toEqual({
      file: 'sh',
      args: ['-c', `sleep ${STEAM_RELAUNCH_DELAY_S}; exec steam -ifrunning "steam://rungameid/3219050300"`],
    });
  });

  it('waits before asking: Steam treats the URL as "focus" while the app is still running', () => {
    expect(STEAM_RELAUNCH_DELAY_S).toBeGreaterThanOrEqual(3);
    expect(steamRelaunchCommand('1', 2.9)!.args[1]).toMatch(/^sleep 2;/);
    expect(steamRelaunchCommand('1', -4)!.args[1]).toMatch(/^sleep 0;/);
  });

  it('returns null for an id that must not reach a shell', () => {
    expect(steamRelaunchCommand('nope')).toBeNull();
  });
});

describe('scheduleSteamRelaunch', () => {
  it('spawns the relauncher detached, ignoring stdio, and unrefs it so our exit is not held up', () => {
    const unref = vi.fn();
    const spawn = vi.fn(() => ({ unref }));
    expect(scheduleSteamRelaunch('3219050300', { spawn })).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith('sh', expect.arrayContaining(['-c']), { detached: true, stdio: 'ignore' });
    expect(unref).toHaveBeenCalledTimes(1);
  });

  it('never throws: a spawn failure reports false and the update still applies on quit', () => {
    const spawn = vi.fn(() => { throw new Error('ENOENT'); });
    expect(scheduleSteamRelaunch('3219050300', { spawn })).toBe(false);
  });

  it('spawns nothing for a bad id', () => {
    const spawn = vi.fn();
    expect(scheduleSteamRelaunch('bad', { spawn })).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });
});
