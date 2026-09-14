import { describe, it, expect } from 'vitest';
import { scanEpicGames, type EpicScanDeps } from './library-scan';

const HOME = '/home/deck';
const STANDALONE_DIR = '/home/deck/.config/legendary';
const HEROIC_APPIMAGE_DIR = '/home/deck/.config/heroic/legendaryConfig/legendary';
const HEROIC_FLATPAK_DIR =
  '/home/deck/.var/app/com.heroicgameslauncher.hgl/config/heroic/legendaryConfig/legendary';

function baseDeps(overrides: Partial<EpicScanDeps> = {}): EpicScanDeps {
  return {
    homeDir: () => HOME,
    env: () => undefined,
    exists: () => false,
    readFile: (p: string) => {
      throw new Error(`unexpected read: ${p}`);
    },
    ...overrides,
  };
}

describe('scanEpicGames', () => {
  it('maps a valid record to an InstalledGame', () => {
    const record = {
      app_name: 'epic123',
      title: 'Alan Wake 2',
      install_path: '/home/deck/Games/Heroic/AlanWake2',
      executable: 'AlanWake2.exe',
      version: '1.2.8',
      platform: 'Windows',
    };
    const installedJsonPath = `${STANDALONE_DIR}/installed.json`;
    const deps = baseDeps({
      exists: (p) => p === installedJsonPath || p === record.install_path,
      readFile: (p) => {
        if (p === installedJsonPath) return JSON.stringify({ [record.app_name]: record });
        throw new Error(`unexpected read: ${p}`);
      },
    });

    expect(scanEpicGames(deps)).toEqual([
      {
        appId: 'epic123',
        name: 'Alan Wake 2',
        installDir: '/home/deck/Games/Heroic/AlanWake2',
        store: 'epic',
      },
    ]);
  });

  it('skips a record missing install_path', () => {
    const record = { app_name: 'noinstallpath', title: 'No Install Path' };
    const installedJsonPath = `${STANDALONE_DIR}/installed.json`;
    const deps = baseDeps({
      exists: (p) => p === installedJsonPath,
      readFile: (p) => {
        if (p === installedJsonPath) return JSON.stringify({ [record.app_name]: record });
        throw new Error(`unexpected read: ${p}`);
      },
    });

    expect(scanEpicGames(deps)).toEqual([]);
  });

  it('skips a record missing app_name', () => {
    const record = { title: 'No App Name', install_path: '/home/deck/Games/Heroic/X' };
    const installedJsonPath = `${STANDALONE_DIR}/installed.json`;
    const deps = baseDeps({
      exists: (p) => p === installedJsonPath || p === record.install_path,
      readFile: (p) => {
        if (p === installedJsonPath) return JSON.stringify({ missingAppName: record });
        throw new Error(`unexpected read: ${p}`);
      },
    });

    expect(scanEpicGames(deps)).toEqual([]);
  });

  it('skips a record whose install_path does not exist on disk', () => {
    const record = {
      app_name: 'gone',
      title: 'Uninstalled',
      install_path: '/home/deck/Games/Heroic/Gone',
    };
    const installedJsonPath = `${STANDALONE_DIR}/installed.json`;
    const deps = baseDeps({
      // installed.json exists, but the install dir itself does not.
      exists: (p) => p === installedJsonPath,
      readFile: (p) => {
        if (p === installedJsonPath) return JSON.stringify({ [record.app_name]: record });
        throw new Error(`unexpected read: ${p}`);
      },
    });

    expect(scanEpicGames(deps)).toEqual([]);
  });

  it('contributes [] for a location with malformed JSON, without throwing', () => {
    const installedJsonPath = `${STANDALONE_DIR}/installed.json`;
    const deps = baseDeps({
      exists: (p) => p === installedJsonPath,
      readFile: (p) => {
        if (p === installedJsonPath) return 'not valid json {{{';
        throw new Error(`unexpected read: ${p}`);
      },
    });

    expect(() => scanEpicGames(deps)).not.toThrow();
    expect(scanEpicGames(deps)).toEqual([]);
  });

  it('merges third-party-installed.json beside the main file', () => {
    const main = {
      app_name: 'mainapp',
      title: 'Main App',
      install_path: '/home/deck/Games/Heroic/MainApp',
    };
    const thirdParty = {
      app_name: 'thirdpartyapp',
      title: 'Third Party App',
      install_path: '/home/deck/Games/Heroic/ThirdPartyApp',
    };
    const installedJsonPath = `${STANDALONE_DIR}/installed.json`;
    const thirdPartyJsonPath = `${STANDALONE_DIR}/third-party-installed.json`;
    const deps = baseDeps({
      exists: (p) =>
        p === installedJsonPath ||
        p === thirdPartyJsonPath ||
        p === main.install_path ||
        p === thirdParty.install_path,
      readFile: (p) => {
        if (p === installedJsonPath) return JSON.stringify({ [main.app_name]: main });
        if (p === thirdPartyJsonPath) return JSON.stringify({ [thirdParty.app_name]: thirdParty });
        throw new Error(`unexpected read: ${p}`);
      },
    });

    expect(scanEpicGames(deps).map((g) => g.appId).sort()).toEqual(['mainapp', 'thirdpartyapp']);
  });

  it('reads the Heroic AppImage/native location', () => {
    const record = {
      app_name: 'heroicgame',
      title: 'Heroic Game',
      install_path: '/home/deck/Games/Heroic/HeroicGame',
    };
    const installedJsonPath = `${HEROIC_APPIMAGE_DIR}/installed.json`;
    const deps = baseDeps({
      exists: (p) => p === installedJsonPath || p === record.install_path,
      readFile: (p) => {
        if (p === installedJsonPath) return JSON.stringify({ [record.app_name]: record });
        throw new Error(`unexpected read: ${p}`);
      },
    });

    expect(scanEpicGames(deps)).toEqual([
      {
        appId: 'heroicgame',
        name: 'Heroic Game',
        installDir: '/home/deck/Games/Heroic/HeroicGame',
        store: 'epic',
      },
    ]);
  });

  it('reads the Heroic Flatpak location', () => {
    const record = {
      app_name: 'flatpakgame',
      title: 'Flatpak Game',
      install_path: '/home/deck/Games/Heroic/FlatpakGame',
    };
    const installedJsonPath = `${HEROIC_FLATPAK_DIR}/installed.json`;
    const deps = baseDeps({
      exists: (p) => p === installedJsonPath || p === record.install_path,
      readFile: (p) => {
        if (p === installedJsonPath) return JSON.stringify({ [record.app_name]: record });
        throw new Error(`unexpected read: ${p}`);
      },
    });

    expect(scanEpicGames(deps)).toEqual([
      {
        appId: 'flatpakgame',
        name: 'Flatpak Game',
        installDir: '/home/deck/Games/Heroic/FlatpakGame',
        store: 'epic',
      },
    ]);
  });

  it('honors $LEGENDARY_CONFIG_PATH for the standalone location', () => {
    const customDir = '/mnt/custom/legendary-config';
    const record = {
      app_name: 'customcfg',
      title: 'Custom Config Game',
      install_path: '/home/deck/Games/Heroic/CustomCfg',
    };
    const installedJsonPath = `${customDir}/installed.json`;
    const deps = baseDeps({
      env: (k) => (k === 'LEGENDARY_CONFIG_PATH' ? customDir : undefined),
      exists: (p) => p === installedJsonPath || p === record.install_path,
      readFile: (p) => {
        if (p === installedJsonPath) return JSON.stringify({ [record.app_name]: record });
        throw new Error(`unexpected read: ${p}`);
      },
    });

    expect(scanEpicGames(deps)).toEqual([
      {
        appId: 'customcfg',
        name: 'Custom Config Game',
        installDir: '/home/deck/Games/Heroic/CustomCfg',
        store: 'epic',
      },
    ]);
  });

  it('honors $XDG_CONFIG_HOME/legendary for the standalone location', () => {
    const xdgDir = '/mnt/custom/xdg-config';
    const record = {
      app_name: 'xdgcfg',
      title: 'XDG Config Game',
      install_path: '/home/deck/Games/Heroic/XdgCfg',
    };
    const installedJsonPath = `${xdgDir}/legendary/installed.json`;
    const deps = baseDeps({
      env: (k) => (k === 'XDG_CONFIG_HOME' ? xdgDir : undefined),
      exists: (p) => p === installedJsonPath || p === record.install_path,
      readFile: (p) => {
        if (p === installedJsonPath) return JSON.stringify({ [record.app_name]: record });
        throw new Error(`unexpected read: ${p}`);
      },
    });

    expect(scanEpicGames(deps)).toEqual([
      {
        appId: 'xdgcfg',
        name: 'XDG Config Game',
        installDir: '/home/deck/Games/Heroic/XdgCfg',
        store: 'epic',
      },
    ]);
  });

  it('merges standalone and Heroic locations, de-duping a shared app_name (first location wins)', () => {
    const standaloneRecord = {
      app_name: 'dup1',
      title: 'Standalone Title',
      install_path: '/home/deck/Games/Standalone/Dup1',
    };
    const heroicRecord = {
      app_name: 'dup1',
      title: 'Heroic Title',
      install_path: '/home/deck/Games/Heroic/Dup1',
    };
    const onlyInHeroic = {
      app_name: 'onlyheroic',
      title: 'Only In Heroic',
      install_path: '/home/deck/Games/Heroic/OnlyHeroic',
    };
    const standalonePath = `${STANDALONE_DIR}/installed.json`;
    const heroicPath = `${HEROIC_APPIMAGE_DIR}/installed.json`;
    const deps = baseDeps({
      exists: (p) =>
        p === standalonePath ||
        p === heroicPath ||
        p === standaloneRecord.install_path ||
        p === heroicRecord.install_path ||
        p === onlyInHeroic.install_path,
      readFile: (p) => {
        if (p === standalonePath) return JSON.stringify({ [standaloneRecord.app_name]: standaloneRecord });
        if (p === heroicPath) {
          return JSON.stringify({
            [heroicRecord.app_name]: heroicRecord,
            [onlyInHeroic.app_name]: onlyInHeroic,
          });
        }
        throw new Error(`unexpected read: ${p}`);
      },
    });

    const games = scanEpicGames(deps);
    expect(games).toHaveLength(2);
    const dup = games.find((g) => g.appId === 'dup1');
    expect(dup).toEqual({
      appId: 'dup1',
      name: 'Standalone Title',
      installDir: '/home/deck/Games/Standalone/Dup1',
      store: 'epic',
    });
    expect(games.map((g) => g.appId)).toContain('onlyheroic');
  });

  it('skips a null entry (valid JSON, corrupted record) without throwing', () => {
    const goodGame = {
      app_name: 'GoodGame',
      title: 'Good Game',
      install_path: '/home/deck/Games/Heroic/GoodGame',
    };
    const installedJsonPath = `${STANDALONE_DIR}/installed.json`;
    const deps = baseDeps({
      exists: (p) => p === installedJsonPath || p === goodGame.install_path,
      readFile: (p) => {
        if (p === installedJsonPath) {
          return JSON.stringify({ [goodGame.app_name]: goodGame, BrokenEntry: null });
        }
        throw new Error(`unexpected read: ${p}`);
      },
    });

    expect(() => scanEpicGames(deps)).not.toThrow();
    expect(scanEpicGames(deps)).toEqual([
      {
        appId: 'GoodGame',
        name: 'Good Game',
        installDir: '/home/deck/Games/Heroic/GoodGame',
        store: 'epic',
      },
    ]);
  });

  it('skips a non-object scalar entry (e.g. a number) without throwing', () => {
    const installedJsonPath = `${STANDALONE_DIR}/installed.json`;
    const deps = baseDeps({
      exists: (p) => p === installedJsonPath,
      readFile: (p) => {
        if (p === installedJsonPath) return JSON.stringify({ x: 42 });
        throw new Error(`unexpected read: ${p}`);
      },
    });

    expect(() => scanEpicGames(deps)).not.toThrow();
    expect(scanEpicGames(deps)).toEqual([]);
  });

  it('returns an empty array when nothing exists anywhere, without throwing', () => {
    const deps = baseDeps();
    expect(() => scanEpicGames(deps)).not.toThrow();
    expect(scanEpicGames(deps)).toEqual([]);
  });
});

it.each(['/Users/player/Library/Application Support', '/Users/player/AppData/Roaming'])('detects Heroic under the platform app-data directory %s', appData => {
  const installed = `${appData}/heroic/legendaryConfig/legendary/installed.json`;
  const result = scanEpicGames(baseDeps({
    appDataDir: () => appData,
    exists: p => p === installed || p === '/games/Example',
    readFile: p => { if (p !== installed) throw new Error('Unexpected path'); return JSON.stringify({ Example: { app_name: 'Example', title: 'Example', install_path: '/games/Example' } }); },
  }));
  expect(result).toEqual([{ store: 'epic', appId: 'Example', name: 'Example', installDir: '/games/Example' }]);
});
