import { describe, expect, it, vi } from 'vitest';
import { enrichLibraryArt } from './enrich-library-art';
import { artUrlFor } from './protocol';
import type { GameEntry, InstalledGame, LibraryGame } from '../../shared/types';

function installed(appId: string, name: string, store: InstalledGame['store'] = 'steam'): InstalledGame {
  return { appId, name, installDir: `/games/${appId}`, store };
}

function game(id: string, steamAppId: string | undefined, art: GameEntry['art'] = {}): GameEntry {
  return { id, name: id, steamAppId, art, recipes: [] };
}

function entry(installedGame: InstalledGame, catalogGame: GameEntry | null): LibraryGame {
  return { installed: installedGame, game: catalogGame, applicableRecipes: [] };
}

const noFetch = async (): Promise<string> => {
  throw new Error('community art source is not wired up yet');
};

describe('enrichLibraryArt', () => {
  it('resolves Steam-cache art for an installed game with a catalog steamAppId', async () => {
    const library = [entry(installed('620', 'Portal 2'), game('portal-2', '620'))];
    const deps = {
      walk: (dir: string) => (dir === '/cache/620' ? ['/cache/620/header.jpg'] : []),
      mtime: () => 0,
      fetchToCache: noFetch,
    };
    const [result] = await enrichLibraryArt(library, '/cache', deps);
    expect(result.game?.art['capsule-wide']?.url).toBe(artUrlFor('/cache/620/header.jpg'));
    expect(result.game?.art['capsule-wide']?.source).toBe('steam-cache');
  });

  it('leaves an entry with no catalog row untouched', async () => {
    const library = [entry(installed('9', 'Unknown Game'), null)];
    const deps = { walk: () => ['/cache/9/header.jpg'], mtime: () => 0, fetchToCache: noFetch };
    const [result] = await enrichLibraryArt(library, '/cache', deps);
    expect(result.game).toBeNull();
  });

  it('leaves an entry whose catalog row has no steamAppId untouched (e.g. Epic/GOG-only)', async () => {
    const library = [entry(installed('epic123', 'GOG-only Game', 'gog'), game('gog-game', undefined))];
    const deps = { walk: () => ['/cache/epic123/header.jpg'], mtime: () => 0, fetchToCache: noFetch };
    const [result] = await enrichLibraryArt(library, '/cache', deps);
    expect(result.game?.art).toEqual({});
  });

  // The exact regression finding 1 fixed: one entry's art lookup throwing must not cost every
  // OTHER entry its art. `mtime` throwing mid-lookup is the real-world shape (Steam rewrites
  // librarycache live; a file walk() just listed can vanish before a later stat on it) — inject
  // that failure for ONE appId and assert the sibling, resolved independently, is unaffected.
  it('isolates a per-entry failure — a game whose mtime throws does not cost its sibling any art', async () => {
    const library = [
      entry(installed('620', 'Portal 2'), game('portal-2', '620')),
      entry(installed('440', 'Team Fortress 2'), game('tf2', '440')),
    ];
    const deps = {
      walk: (dir: string) => {
        if (dir === '/cache/620') return ['/cache/620/header.jpg'];
        if (dir === '/cache/440') return ['/cache/440/header.jpg'];
        return [];
      },
      mtime: (p: string) => {
        if (p.startsWith('/cache/620/')) throw new Error('ENOENT: file vanished mid-race');
        return 0;
      },
      fetchToCache: noFetch,
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const [portal2, tf2] = await enrichLibraryArt(library, '/cache', deps);
    warn.mockRestore();

    // The raced game keeps whatever art it already had (none here) — not a thrown/rejected call.
    expect(portal2.game?.art).toEqual({});
    // The sibling, resolved independently, is completely unaffected.
    expect(tf2.game?.art['capsule-wide']?.url).toBe(artUrlFor('/cache/440/header.jpg'));
  });

  it('never fetches the community source — it stays OFF regardless of what the catalog offers', async () => {
    const library = [
      entry(installed('620', 'Portal 2'), game('portal-2', '620', { background: { ref: 'sgdb:1', source: 'steamgriddb' } })),
    ];
    const deps = { walk: () => [], mtime: () => 0, fetchToCache: vi.fn(noFetch) };
    const [result] = await enrichLibraryArt(library, '/cache', deps);
    expect(deps.fetchToCache).not.toHaveBeenCalled();
    expect(result.game?.art.background).toBeUndefined();
  });
});
