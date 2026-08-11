import { describe, it, expect } from 'vitest';
import { resolveOwnExe, normalizeExe, findSelfShortcuts, type SelfDeps } from './self';
import { gridAppId } from './appid';
import type { ShortcutsObject } from './vdf';
import type { SteamUser } from '../../shared/types';

const APPIMAGE = '/home/deck/Applications/Loadkit-x86_64.AppImage';

const user = (id: string): SteamUser => ({
  id,
  configDir: `/steam/userdata/${id}/config`,
  shortcutsVdf: `/steam/userdata/${id}/config/shortcuts.vdf`,
  gridDir: `/steam/userdata/${id}/config/grid`,
});

const shortcuts = (...entries: Array<Record<string, unknown>>): ShortcutsObject => ({
  shortcuts: entries.map((e) => ({ AppName: 'x', Exe: '', LaunchOptions: '', ...e })) as never,
});

/** identity realpath - the tests that care about symlinks override it */
const deps = (obj: ShortcutsObject | null, realpath = (p: string) => p): SelfDeps => ({
  readShortcuts: () => obj,
  realpath,
});

describe('resolveOwnExe', () => {
  it('prefers $APPIMAGE, because app.getPath("exe") is the extracted /tmp binary', () => {
    expect(resolveOwnExe('linux', { APPIMAGE }, '/tmp/.mount_abc/loadkit')).toBe(APPIMAGE);
  });

  it('falls back to execPath when not running from an AppImage', () => {
    expect(resolveOwnExe('linux', {}, '/opt/Loadkit/loadkit')).toBe('/opt/Loadkit/loadkit');
  });

  it('is a no-op off Linux', () => {
    expect(resolveOwnExe('darwin', { APPIMAGE }, '/x')).toBeNull();
    expect(resolveOwnExe('win32', {}, '/x')).toBeNull();
  });
});

describe('normalizeExe', () => {
  it('leaves a bare path alone', () => {
    expect(normalizeExe(APPIMAGE, (p) => p)).toBe(APPIMAGE);
  });

  it('strips surrounding quotes', () => {
    expect(normalizeExe(`"${APPIMAGE}"`, (p) => p)).toBe(APPIMAGE);
  });

  it('resolves symlinks', () => {
    expect(normalizeExe('/link/Loadkit-x86_64.AppImage', () => APPIMAGE)).toBe(APPIMAGE);
  });

  it('falls back to the literal path when realpath throws', () => {
    expect(normalizeExe('/gone/Loadkit-x86_64.AppImage', () => { throw new Error('ENOENT'); }))
      .toBe('/gone/Loadkit-x86_64.AppImage');
  });
});

describe('findSelfShortcuts', () => {
  it('matches an exact unquoted exe and derives the grid id from the STORED exe', () => {
    const obj = shortcuts(
      { AppName: 'Netflix', Exe: '/usr/bin/flatpak' },
      { AppName: 'Loadkit-x86_64', Exe: APPIMAGE, icon: '' },
    );
    const { found, warnings } = findSelfShortcuts(APPIMAGE, [user('7')], deps(obj));
    expect(warnings).toEqual([]);
    expect(found).toHaveLength(1);
    expect(found[0].index).toBe(1);
    expect(found[0].gridId).toBe(gridAppId(APPIMAGE, 'Loadkit-x86_64'));
    expect(found[0].gridDir).toBe('/steam/userdata/7/config/grid');
    expect(found[0].iconIsEmpty).toBe(true);
  });

  it('matches a quoted exe but still keys the grid id on the raw stored string', () => {
    const obj = shortcuts({ AppName: 'Loadkit', Exe: `"${APPIMAGE}"` });
    const { found } = findSelfShortcuts(APPIMAGE, [user('7')], deps(obj));
    expect(found).toHaveLength(1);
    // Steam computed its id from the bytes it wrote, quotes included.
    expect(found[0].gridId).toBe(gridAppId(`"${APPIMAGE}"`, 'Loadkit'));
  });

  it('ignores the name the user gave the shortcut', () => {
    const obj = shortcuts({ AppName: 'my couch thing', Exe: APPIMAGE });
    expect(findSelfShortcuts(APPIMAGE, [user('7')], deps(obj)).found).toHaveLength(1);
  });

  it('falls back to a unique basename match when the file moved', () => {
    const obj = shortcuts({ AppName: 'Loadkit', Exe: '/old/path/Loadkit-x86_64.AppImage' });
    const { found, warnings } = findSelfShortcuts(APPIMAGE, [user('7')], deps(obj));
    expect(warnings).toEqual([]);
    expect(found).toHaveLength(1);
  });

  it('skips and warns when two shortcuts share our basename', () => {
    const obj = shortcuts(
      { AppName: 'Loadkit old', Exe: '/a/Loadkit-x86_64.AppImage' },
      { AppName: 'Loadkit new', Exe: '/b/Loadkit-x86_64.AppImage' },
    );
    const { found, warnings } = findSelfShortcuts(APPIMAGE, [user('7')], deps(obj));
    expect(found).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Loadkit-x86_64.AppImage');
  });

  it('prefers the exact match even when other basename candidates exist', () => {
    const obj = shortcuts(
      { AppName: 'stale', Exe: '/a/Loadkit-x86_64.AppImage' },
      { AppName: 'real', Exe: APPIMAGE },
    );
    const { found, warnings } = findSelfShortcuts(APPIMAGE, [user('7')], deps(obj));
    expect(warnings).toEqual([]);
    expect(found).toHaveLength(1);
    expect(found[0].index).toBe(1);
  });

  it('says nothing when Loadkit simply has not been added yet', () => {
    const obj = shortcuts({ AppName: 'Netflix', Exe: '/usr/bin/flatpak' });
    const { found, warnings } = findSelfShortcuts(APPIMAGE, [user('7')], deps(obj));
    expect(found).toEqual([]);
    expect(warnings).toEqual([]); // NOT a warning - this is the common case
  });

  it('reports a non-empty icon so the caller leaves it alone', () => {
    const obj = shortcuts({ AppName: 'Loadkit', Exe: APPIMAGE, icon: '/home/deck/mine.png' });
    expect(findSelfShortcuts(APPIMAGE, [user('7')], deps(obj)).found[0].iconIsEmpty).toBe(false);
  });

  it('treats a whitespace-only icon as empty', () => {
    const obj = shortcuts({ AppName: 'Loadkit', Exe: APPIMAGE, icon: '   ' });
    expect(findSelfShortcuts(APPIMAGE, [user('7')], deps(obj)).found[0].iconIsEmpty).toBe(true);
  });

  it('warns and skips a corrupt shortcuts.vdf', () => {
    const { found, warnings } = findSelfShortcuts(APPIMAGE, [user('7')], deps(null));
    expect(found).toEqual([]);
    expect(warnings[0]).toContain('corrupt');
  });

  it('scans every Steam user on the machine', () => {
    const obj = shortcuts({ AppName: 'Loadkit', Exe: APPIMAGE });
    const { found } = findSelfShortcuts(APPIMAGE, [user('7'), user('8')], deps(obj));
    expect(found.map((f) => f.userId)).toEqual(['7', '8']);
  });

  it('is silent when Steam is installed but has no users', () => {
    expect(findSelfShortcuts(APPIMAGE, [], deps(shortcuts())))
      .toEqual({ found: [], warnings: [] });
  });
});
