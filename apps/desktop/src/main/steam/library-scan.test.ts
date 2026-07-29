import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLibraryFolders, parseAppManifest, scanInstalledGames } from './library-scan';

const fixture = (name: string) => readFileSync(join(__dirname, '__fixtures__', name), 'utf-8');

describe('parseLibraryFolders', () => {
  it('returns every library path, including an SD card', () => {
    expect(parseLibraryFolders(fixture('libraryfolders.vdf'))).toEqual([
      '/home/deck/.local/share/Steam',
      '/run/media/mmcblk0p1',
    ]);
  });

  it('returns an empty array for garbage rather than throwing', () => {
    expect(parseLibraryFolders('not a vdf')).toEqual([]);
  });
});

describe('parseAppManifest', () => {
  it('extracts appid, name and installdir', () => {
    expect(parseAppManifest(fixture('appmanifest_1693980.acf'))).toEqual({
      appId: '1693980',
      name: 'Dead Space',
      installdir: 'Dead Space (2023)',
    });
  });

  it('returns null when a required field is missing', () => {
    expect(parseAppManifest(fixture('appmanifest_broken.acf'))).toBeNull();
  });
});

describe('scanInstalledGames', () => {
  const deps = {
    readFile: (p: string) => {
      if (p.endsWith('libraryfolders.vdf')) return fixture('libraryfolders.vdf');
      if (p.endsWith('appmanifest_1693980.acf')) return fixture('appmanifest_1693980.acf');
      if (p.endsWith('appmanifest_broken.acf')) return fixture('appmanifest_broken.acf');
      throw new Error(`unexpected read: ${p}`);
    },
    readDir: (p: string) => {
      if (p === '/home/deck/.local/share/Steam/steamapps') return ['appmanifest_1693980.acf', 'other.txt'];
      if (p === '/run/media/mmcblk0p1/steamapps') return ['appmanifest_broken.acf'];
      return [];
    },
    exists: () => true,
  };

  it('returns installed games with absolute install paths', () => {
    expect(scanInstalledGames('/home/deck/.local/share/Steam', deps)).toEqual([
      {
        appId: '1693980',
        name: 'Dead Space',
        installDir: '/home/deck/.local/share/Steam/steamapps/common/Dead Space (2023)',
        libraryPath: '/home/deck/.local/share/Steam',
      },
    ]);
  });

  it('skips a malformed manifest without dropping the rest of the scan', () => {
    const games = scanInstalledGames('/home/deck/.local/share/Steam', deps);
    expect(games.map((g) => g.appId)).not.toContain('999999');
    expect(games).toHaveLength(1);
  });

  it('returns an empty array when libraryfolders.vdf is unreadable', () => {
    const throwing = { ...deps, readFile: () => { throw new Error('ENOENT'); } };
    expect(scanInstalledGames('/home/deck/.local/share/Steam', throwing)).toEqual([]);
  });
});
