import { describe, it, expect } from 'vitest';
import { resolveOwnExe, normalizeExe, findSelfShortcuts, type SelfDeps } from './self';
import { gridAppId, shortcutId } from './appid';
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

/** Entries EXACTLY as given, with no capitalised defaults merged in - the only way to build a
 *  file whose keys are all lowercase, which is what Steam has been seen writing. */
const rawShortcuts = (...entries: Array<Record<string, unknown>>): ShortcutsObject =>
  ({ shortcuts: entries as never });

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

  // A blank $APPIMAGE is exported by some launchers. '' must not become a "path": it matches
  // every basename, and an empty stored Exe would have matched it outright.
  it('ignores a blank $APPIMAGE and falls back to execPath', () => {
    expect(resolveOwnExe('linux', { APPIMAGE: '' }, '/opt/Loadkit/loadkit')).toBe('/opt/Loadkit/loadkit');
    expect(resolveOwnExe('linux', { APPIMAGE: '   ' }, '/opt/Loadkit/loadkit')).toBe('/opt/Loadkit/loadkit');
  });

  it('is null when there is no usable path at all', () => {
    expect(resolveOwnExe('linux', { APPIMAGE: '' }, '')).toBeNull();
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

  it('never takes a mod’s tile for Loadkit’s own: it runs the same AppImage, with --play-mod', () => {
    const obj = shortcuts(
      { AppName: 'They Hunger', Exe: APPIMAGE, LaunchOptions: '--play-mod=they-hunger', appid: -1 },
      { AppName: 'Loadkit', Exe: APPIMAGE, appid: shortcutId(APPIMAGE, 'Loadkit') },
      { AppName: 'Poke646', Exe: APPIMAGE, launchoptions: '--play-mod=poke646' },
    );
    const { found, warnings } = findSelfShortcuts(APPIMAGE, [user('7')], deps(obj));
    expect(warnings).toEqual([]);
    expect(found.map((s) => [s.index, s.appName])).toEqual([[1, 'Loadkit']]);
    // With only mod tiles there is no Loadkit tile, even by the moved-file fallback.
    const onlyMods = shortcuts({ AppName: 'They Hunger', Exe: '/old/Loadkit-x86_64.AppImage', LaunchOptions: '--play-mod=they-hunger' });
    expect(findSelfShortcuts(APPIMAGE, [user('7')], deps(onlyMods)).found).toEqual([]);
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

  // vdf.ts's isValid accepts either casing (hasKeyCI), so a real lowercase-keyed file gets this
  // far. Reading `entry.Exe` exact-case then returns undefined for every entry: no match, no
  // warning, and refreshSelfArtwork reports success having done nothing.
  it('matches an entry whose keys are all lowercase', () => {
    const obj = rawShortcuts(
      { appname: 'Netflix', exe: '/usr/bin/flatpak', launchoptions: '' },
      { appname: 'Loadkit', exe: APPIMAGE, launchoptions: '', icon: '' },
    );
    const { found, warnings } = findSelfShortcuts(APPIMAGE, [user('7')], deps(obj));
    expect(warnings).toEqual([]);
    expect(found).toHaveLength(1);
    expect(found[0].index).toBe(1);
    expect(found[0].exe).toBe(APPIMAGE);
    expect(found[0].appName).toBe('Loadkit');
    expect(found[0].iconIsEmpty).toBe(true);
  });

  it('reads a capitalised Icon key when reporting the icon as already set', () => {
    const obj = rawShortcuts({ AppName: 'Loadkit', Exe: APPIMAGE, LaunchOptions: '', Icon: '/home/deck/mine.png' });
    expect(findSelfShortcuts(APPIMAGE, [user('7')], deps(obj)).found[0].iconIsEmpty).toBe(false);
  });

  // Mixed casing is the nastiest form: exact-case reads gave gridAppId(exe, undefined), which is
  // a real-looking id for a shortcut that does not exist - art written where Steam never looks,
  // and that garbage path then persisted into the user's icon field.
  it('derives no garbage id from a mixed-case entry', () => {
    const obj = rawShortcuts({ appname: 'Loadkit', Exe: APPIMAGE, LaunchOptions: '' });
    const { found } = findSelfShortcuts(APPIMAGE, [user('7')], deps(obj));
    expect(found).toHaveLength(1);
    expect(found[0].gridId).toBe(gridAppId(APPIMAGE, 'Loadkit'));
    expect(found[0].gridId).not.toBe(gridAppId(APPIMAGE, String(undefined)));
  });

  // The entry's own appid IS the id Steam uses. The CRC32 derivation only reproduces it while
  // Exe + AppName are byte-identical to creation time - which a rename or a move breaks, and
  // both are cases this feature is meant to survive.
  it("prefers the entry's own appid over the derived one", () => {
    const renamed = rawShortcuts({
      AppName: 'my couch thing', // renamed after creation, so the derivation no longer matches
      Exe: APPIMAGE,
      LaunchOptions: '',
      appid: shortcutId(APPIMAGE, 'Loadkit'), // Steam stores the SIGNED form
    });
    const { found } = findSelfShortcuts(APPIMAGE, [user('7')], deps(renamed));
    // Unsigned form of the same number - identical to what gridAppId produced at creation.
    expect(found[0].gridId).toBe(gridAppId(APPIMAGE, 'Loadkit'));
    expect(found[0].gridId).not.toBe(gridAppId(APPIMAGE, 'my couch thing'));
  });

  it('falls back to the derivation when the entry carries no appid', () => {
    const obj = shortcuts({ AppName: 'Loadkit', Exe: APPIMAGE });
    expect(findSelfShortcuts(APPIMAGE, [user('7')], deps(obj)).found[0].gridId)
      .toBe(gridAppId(APPIMAGE, 'Loadkit'));
  });

  it('reads a capitalised AppID key too', () => {
    const obj = rawShortcuts({ AppName: 'Loadkit', Exe: APPIMAGE, LaunchOptions: '', AppID: -12345 });
    expect(findSelfShortcuts(APPIMAGE, [user('7')], deps(obj)).found[0].gridId)
      .toBe(String(-12345 >>> 0));
  });

  it('matches nothing when our own exe is blank', () => {
    const obj = shortcuts(
      { AppName: 'No exe', Exe: '' },
      { AppName: 'Loadkit', Exe: APPIMAGE },
    );
    // '' would otherwise hit the empty-Exe entry at index 0 - art onto an unrelated shortcut.
    expect(findSelfShortcuts('', [user('7')], deps(obj))).toEqual({ found: [], warnings: [] });
  });

  it('skips entries with an empty exe when falling back to the basename', () => {
    const obj = shortcuts({ AppName: 'No exe', Exe: '' }, { AppName: 'Loadkit', Exe: '/old/Loadkit-x86_64.AppImage' });
    const { found, warnings } = findSelfShortcuts(APPIMAGE, [user('7')], deps(obj));
    expect(warnings).toEqual([]);
    expect(found).toHaveLength(1);
    expect(found[0].index).toBe(1);
  });
});
