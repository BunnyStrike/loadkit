import { describe, expect, it } from 'vitest';
import { buildShortcutEntry, buildTileShortcutEntry } from './shortcut';
import { addEntry, emptyShortcuts, findByName, removeEntry } from './vdf';

const spec = {
  name: 'My Base',
  exe: '/usr/bin/flatpak',
  launchOptions: 'run -- org.prismlauncher.PrismLauncher --launch vanilla --world MyBase',
  startDir: '/usr/bin/',
};

describe('buildTileShortcutEntry', () => {
  // The tile is named for what the player pinned, never for the launcher — a Steam library full
  // of entries called "Prism Launcher" is the experience this feature exists to remove.
  it('names the shortcut after the tile and keeps its launch options', () => {
    const e = buildTileShortcutEntry(spec);
    expect(e.AppName).toBe('My Base');
    expect(e.LaunchOptions).toBe(spec.launchOptions);
    expect(e.Exe).toBe('/usr/bin/flatpak');
    expect(e.StartDir).toBe('/usr/bin/');
  });

  // Two tiles on the SAME exe (both go through flatpak) must not collide, or pinning a second
  // world silently overwrites the first in Steam's library.
  it('gives two tiles on the same exe distinct appids', () => {
    const other = { ...spec, name: 'Creative', launchOptions: `${spec.launchOptions}-x` };
    expect(buildTileShortcutEntry(spec).appid).not.toBe(buildTileShortcutEntry(other).appid);
  });

  it('derives appid the same way the catalog path does, for the same exe and name', () => {
    const entry = { id: 'x', name: 'My Base', url: '', category: 'Games', art: {},
      sources: [{ platform: 'linux' as const, runnerType: 'flatpak', installSource: 'org.prismlauncher.PrismLauncher' }] };
    const viaCatalog = buildShortcutEntry(entry as never, '/opt/loadkit', 'linux', '/home/deck');
    expect(buildTileShortcutEntry({ ...spec, exe: viaCatalog.Exe }).appid).toBe(viaCatalog.appid);
  });

  it('leaves the icon empty when none is supplied, rather than inventing a path', () => {
    expect(buildTileShortcutEntry(spec).icon).toBe('');
  });

  // Round-trips through the SAME vdf helpers the catalog path uses — this is the check that the
  // tile entry is a normal shortcut and not a special case Steam might reject.
  it('adds and removes through the existing vdf helpers', () => {
    const obj = addEntry(emptyShortcuts(), buildTileShortcutEntry(spec));
    expect(findByName(obj, 'My Base')).not.toBe(-1);
    expect(findByName(removeEntry(obj, 'My Base'), 'My Base')).toBe(-1);
  });
});
