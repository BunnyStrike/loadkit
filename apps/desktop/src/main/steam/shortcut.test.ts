import { describe, it, expect } from 'vitest';
import { buildModTileEntry, buildShortcutEntry } from './shortcut';
import { FAKE_MOD } from '../mods/__fixtures__/fake-mod';
import { shortcutId } from './appid';

const entry = { id: 'netflix', name: 'Netflix', url: 'https://netflix.com', art: { 'cover-2:3': { url: 'c' } }, category: 'E' };
const HOME = '/home/deck';

describe('buildShortcutEntry', () => {
  it('builds a valid Steam entry with the browser Exe/LaunchOptions and stable appid', () => {
    const e = buildShortcutEntry(entry, '/opt/Loadkit', 'linux', HOME);
    expect(e.AppName).toBe('Netflix');
    expect(e.Exe).toBe('/usr/bin/flatpak');           // from steamLaunchSpec
    expect(e.LaunchOptions).toContain('--kiosk');
    expect(e.LaunchOptions).toContain('https://netflix.com');
    expect(e.appid).toBe(shortcutId('/usr/bin/flatpak', 'Netflix')); // hashed from the ACTUAL Exe written
    expect(e.IsHidden).toBe(false);
    expect(e.AllowDesktopConfig).toBe(true);
  });

  it('an AppImage entry hashes its appid from the AppImage path, not the browser', () => {
    const ai = { ...entry, id: 'thing', name: 'Some Thing',
      sources: [{ platform: 'linux' as const, runnerType: 'appimage', installSource: 'https://example.com/Some.AppImage', sha256: 'ab' }] };
    const e = buildShortcutEntry(ai, '/opt/Loadkit', 'linux', HOME);
    expect(e.Exe).toBe('/home/deck/Applications/Some Thing.AppImage');
    expect(e.StartDir).toBe('/home/deck/Applications/');
    expect(e.appid).toBe(shortcutId('/home/deck/Applications/Some Thing.AppImage', 'Some Thing'));
  });
});

describe('buildModTileEntry', () => {
  const release = { ...FAKE_MOD, title: 'They Hunger', modId: 'they-hunger' };
  const APP = '/home/deck/Applications/Loadkit-x86_64.AppImage';

  it('has exactly the fields a mod tile needs, with desktop configuration off', () => {
    const e = buildModTileEntry(release, APP);
    expect(e).toMatchObject({
      AppName: 'They Hunger',
      Exe: APP,
      LaunchOptions: '--play-mod=they-hunger',
      StartDir: '/home/deck/Applications/',
      AllowDesktopConfig: false,
      AllowOverlay: true,
      IsHidden: false,
      icon: '',
      appid: shortcutId(APP, 'They Hunger'),
    });
  });
});
