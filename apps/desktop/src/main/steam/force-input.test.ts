import { describe, it, expect, vi } from 'vitest';
import {
  steamForceInputPlan,
  forceSteamInput,
  createFocusRefireThrottle,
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

describe('forceSteamInput', () => {
  const target = { url: 'steam://forceinputappid/3219050300' };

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
