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

  // Steam's own play history: most players start games from Steam, not LoadKit.
  const acf = (lastPlayed?: string) => `"AppState"\n{\n\t"appid"\t\t"214490"\n\t"name"\t\t"Alien: Isolation"\n\t"installdir"\t\t"Alien Isolation"\n${lastPlayed === undefined ? '' : `\t"LastPlayed"\t\t"${lastPlayed}"\n`}}\n`;
  const NOW = Date.parse('2026-09-23T12:00:00Z');

  it('reads LastPlayed as an ISO time', () => {
    expect(parseAppManifest(acf('1786135502'), NOW)?.lastPlayedAt).toBe(new Date(1786135502 * 1000).toISOString());
  });

  it.each([['absent', undefined], ['never played', '0'], ['malformed', 'soon'], ['in the future', String(NOW / 1000 + 7 * 86400)]])(
    'leaves lastPlayedAt out when LastPlayed is %s',
    (_label, raw) => {
      const m = parseAppManifest(acf(raw), NOW);
      expect(m).not.toBeNull();
      expect(m).not.toHaveProperty('lastPlayedAt');
    },
  );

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
        store: 'steam',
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

describe('scanInstalledGames — path containment and tool filtering', () => {
  it('skips a manifest whose installdir attempts a path traversal', () => {
    const deps = {
      readFile: (p: string) => {
        if (p.endsWith('libraryfolders.vdf')) return fixture('libraryfolders.vdf');
        if (p.endsWith('appmanifest_traversal.acf')) return fixture('appmanifest_traversal.acf');
        throw new Error(`unexpected read: ${p}`);
      },
      readDir: (p: string) => {
        if (p === '/home/deck/.local/share/Steam/steamapps') return ['appmanifest_traversal.acf'];
        return [];
      },
      exists: () => true,
    };
    expect(scanInstalledGames('/home/deck/.local/share/Steam', deps)).toEqual([]);
  });

  it('accepts a manifest whose installdir is a nested path that stays contained', () => {
    const deps = {
      readFile: (p: string) => {
        if (p.endsWith('libraryfolders.vdf')) return fixture('libraryfolders.vdf');
        if (p.endsWith('appmanifest_nested.acf')) return fixture('appmanifest_nested.acf');
        throw new Error(`unexpected read: ${p}`);
      },
      readDir: (p: string) => {
        if (p === '/home/deck/.local/share/Steam/steamapps') return ['appmanifest_nested.acf'];
        return [];
      },
      exists: () => true,
    };
    expect(scanInstalledGames('/home/deck/.local/share/Steam', deps)).toEqual([
      {
        appId: '222222',
        name: 'Nested Game',
        installDir: '/home/deck/.local/share/Steam/steamapps/common/Some Game/Sub',
        store: 'steam',
        libraryPath: '/home/deck/.local/share/Steam',
      },
    ]);
  });

  it('excludes known Steam tool installs (e.g. Proton) while keeping real games', () => {
    const deps = {
      readFile: (p: string) => {
        if (p.endsWith('libraryfolders.vdf')) return fixture('libraryfolders.vdf');
        if (p.endsWith('appmanifest_1693980.acf')) return fixture('appmanifest_1693980.acf');
        if (p.endsWith('appmanifest_proton.acf')) return fixture('appmanifest_proton.acf');
        throw new Error(`unexpected read: ${p}`);
      },
      readDir: (p: string) => {
        if (p === '/home/deck/.local/share/Steam/steamapps') {
          return ['appmanifest_1693980.acf', 'appmanifest_proton.acf'];
        }
        return [];
      },
      exists: () => true,
    };
    const games = scanInstalledGames('/home/deck/.local/share/Steam', deps);
    expect(games.map((g) => g.appId)).toEqual(['1693980']);
  });

  it('skips a manifest whose installDir does not exist on disk', () => {
    const deps = {
      readFile: (p: string) => {
        if (p.endsWith('libraryfolders.vdf')) return fixture('libraryfolders.vdf');
        if (p.endsWith('appmanifest_1693980.acf')) return fixture('appmanifest_1693980.acf');
        throw new Error(`unexpected read: ${p}`);
      },
      readDir: (p: string) => {
        if (p === '/home/deck/.local/share/Steam/steamapps') return ['appmanifest_1693980.acf'];
        return [];
      },
      exists: () => false,
    };
    expect(scanInstalledGames('/home/deck/.local/share/Steam', deps)).toEqual([]);
  });

  it('excludes appid 228980 (Steamworks Shared) from results', () => {
    const deps = {
      readFile: (p: string) => {
        if (p.endsWith('libraryfolders.vdf')) return fixture('libraryfolders.vdf');
        if (p.endsWith('appmanifest_228980.acf')) return fixture('appmanifest_228980.acf');
        throw new Error(`unexpected read: ${p}`);
      },
      readDir: (p: string) => {
        if (p === '/home/deck/.local/share/Steam/steamapps') return ['appmanifest_228980.acf'];
        return [];
      },
      exists: () => true,
    };
    expect(scanInstalledGames('/home/deck/.local/share/Steam', deps)).toEqual([]);
  });

  it('includes a real game and excludes Steamworks Shared from the same library', () => {
    const deps = {
      readFile: (p: string) => {
        if (p.endsWith('libraryfolders.vdf')) return fixture('libraryfolders.vdf');
        if (p.endsWith('appmanifest_1693980.acf')) return fixture('appmanifest_1693980.acf');
        if (p.endsWith('appmanifest_228980.acf')) return fixture('appmanifest_228980.acf');
        throw new Error(`unexpected read: ${p}`);
      },
      readDir: (p: string) => {
        if (p === '/home/deck/.local/share/Steam/steamapps') {
          return ['appmanifest_1693980.acf', 'appmanifest_228980.acf'];
        }
        return [];
      },
      exists: () => true,
    };
    const games = scanInstalledGames('/home/deck/.local/share/Steam', deps);
    expect(games).toHaveLength(1);
    expect(games[0].appId).toBe('1693980');
    expect(games[0].name).toBe('Dead Space');
  });

  it('excludes Proton by prefix while keeping real games (both filtering mechanisms live)', () => {
    const deps = {
      readFile: (p: string) => {
        if (p.endsWith('libraryfolders.vdf')) return fixture('libraryfolders.vdf');
        if (p.endsWith('appmanifest_1693980.acf')) return fixture('appmanifest_1693980.acf');
        if (p.endsWith('appmanifest_proton.acf')) return fixture('appmanifest_proton.acf');
        if (p.endsWith('appmanifest_228980.acf')) return fixture('appmanifest_228980.acf');
        throw new Error(`unexpected read: ${p}`);
      },
      readDir: (p: string) => {
        if (p === '/home/deck/.local/share/Steam/steamapps') {
          return ['appmanifest_1693980.acf', 'appmanifest_proton.acf', 'appmanifest_228980.acf'];
        }
        return [];
      },
      exists: () => true,
    };
    const games = scanInstalledGames('/home/deck/.local/share/Steam', deps);
    expect(games.map((g) => g.appId)).toEqual(['1693980']);
  });
});
