import { describe, expect, it, vi } from 'vitest';
import { adoptRelaunchEnv, relaunchTarget, selfAppIdFrom } from './relaunch-target';

const APPIMAGE = '/home/deck/Applications/Loadkit-x86_64.AppImage';
/** Loadkit's own tile, and a mod's tile (the ids Steam gives a process it started from that tile). */
const SELF = '3219050300';
const MOD_TILE = '2899384832';
const fromModTile = { SteamAppId: MOD_TILE, SteamGameId: '12452935467224424448', SteamOverlayGameId: '12452935467224424448', HOME: '/home/deck' };
const fromOwnTile = { SteamAppId: SELF, SteamGameId: '13825715762712543232', HOME: '/home/deck' };

describe('relaunchTarget', () => {
  it('started from a mod tile: relaunches through Loadkit’s own tile, never the mod’s, and never passes --play-mod on', () => {
    const t = relaunchTarget({ platform: 'linux', argv: [APPIMAGE, '--play-mod=they-hunger', '--no-sandbox'], env: fromModTile, selfAppId: () => SELF });
    expect(t.steamAppId).toBe(SELF);
    expect(t.args).toEqual(['--no-sandbox']);
    expect(t.env).toEqual({ SteamAppId: SELF, HOME: '/home/deck' });
  });

  it('started from a mod tile with no Loadkit tile in Steam: starts the AppImage directly, with none of the mod tile’s ids', () => {
    const t = relaunchTarget({ platform: 'linux', argv: [APPIMAGE, '--play-mod=they-hunger'], env: fromModTile, selfAppId: () => null });
    expect(t).toEqual({ steamAppId: null, args: [], env: { HOME: '/home/deck' } });
  });

  it('treats a failed look for Loadkit’s own tile, or a nonsense id, as no tile', () => {
    const argv = [APPIMAGE, '--play-mod=they-hunger'];
    expect(relaunchTarget({ platform: 'linux', argv, env: fromModTile, selfAppId: () => { throw new Error('unreadable'); } }).steamAppId).toBeNull();
    expect(relaunchTarget({ platform: 'linux', argv, env: fromModTile, selfAppId: () => '1; rm -rf /' }).steamAppId).toBeNull();
  });

  it('started from Loadkit’s own tile: unchanged, and its own Steam tiles are never looked up', () => {
    const selfAppId = vi.fn(() => '1');
    const env = { ...fromOwnTile };
    const t = relaunchTarget({ platform: 'linux', argv: [APPIMAGE, '--no-sandbox'], env, selfAppId });
    expect(t).toEqual({ steamAppId: SELF, args: ['--no-sandbox'], env });
    expect(t.env).toBe(env);
    expect(selfAppId).not.toHaveBeenCalled();
  });

  it('started outside Steam: starts itself directly, as before', () => {
    expect(relaunchTarget({ platform: 'linux', argv: [APPIMAGE], env: { HOME: '/home/deck' }, selfAppId: () => SELF })).toMatchObject({ steamAppId: null, args: [] });
  });

  it('off Linux never relaunches through Steam, whatever Steam set (the updater relaunches the app itself there)', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      expect(relaunchTarget({ platform, argv: [APPIMAGE], env: fromOwnTile, selfAppId: () => SELF }).steamAppId).toBeNull();
      expect(relaunchTarget({ platform, argv: [APPIMAGE, '--play-mod=they-hunger'], env: fromModTile, selfAppId: () => SELF }).steamAppId).toBeNull();
    }
  });

  it('a --play-mod that names no catalog mod was never a mod start, and is still not passed on', () => {
    const t = relaunchTarget({ platform: 'linux', argv: [APPIMAGE, '--play-mod=../x'], env: fromOwnTile, selfAppId: () => null });
    expect(t).toMatchObject({ steamAppId: SELF, args: [] });
  });
});

describe('adoptRelaunchEnv', () => {
  it('drops the mod tile’s ids from an environment a relaunch inherits, and leaves everything else', () => {
    const env: Record<string, string | undefined> = { ...fromModTile, PATH: '/usr/bin' };
    adoptRelaunchEnv(env, relaunchTarget({ platform: 'linux', argv: [APPIMAGE, '--play-mod=they-hunger'], env, selfAppId: () => null }));
    expect(env).toEqual({ HOME: '/home/deck', PATH: '/usr/bin' });
  });
  it('changes nothing for a start from Loadkit’s own tile', () => {
    const env: Record<string, string | undefined> = { ...fromOwnTile };
    adoptRelaunchEnv(env, relaunchTarget({ platform: 'linux', argv: [APPIMAGE], env: { ...env }, selfAppId: () => null }));
    expect(env).toEqual(fromOwnTile);
  });
});

describe('selfAppIdFrom', () => {
  it('is the one id every Steam user’s Loadkit tile shares, else none', () => {
    expect(selfAppIdFrom([{ gridId: SELF }, { gridId: SELF }])).toBe(SELF);
    expect(selfAppIdFrom([])).toBeNull();
    expect(selfAppIdFrom([{ gridId: SELF }, { gridId: '42' }])).toBeNull();
  });
});
