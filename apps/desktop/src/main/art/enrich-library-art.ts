import type { GameLibraryEntry } from '../../shared/types';
import { readLibraryCache } from '../steam/librarycache';
import { resolveArtForEntry } from './resolve';

export interface EnrichLibraryArtDeps {
  /** All files under a directory, recursively, as absolute paths — the real implementation is
   *  art/walk.ts's `walk`; a fake here lets a test build a cache fixture without touching disk. */
  walk: (dir: string) => string[];
  mtime: (path: string) => number;
  /** Downloads a community-art ref to <userData>/loadkit/art-cache/ and returns the local path.
   *  Never actually invoked today — the community source is off (see art/resolve.ts) — but
   *  ArtContext requires it, and a thrown rejection is exactly what resolveArtForEntry already
   *  treats as "this kind can't be resolved," never fatal. */
  fetchToCache: (ref: string) => Promise<string>;
}

/** Enrich each installed game's art with its local Steam library-cache art (see the precedence
 *  comment in art/resolve.ts). `cacheDir` is the caller's already-resolved
 *  `<steamRoot>/appcache/librarycache` — this module has no Steam-root or Electron-path
 *  knowledge of its own, so it stays free of any Electron dependency and is unit-testable on
 *  its own (unlike the rest of src/main/index.ts, which is Electron-tainted wiring).
 *
 *  Only `GameEntry` carries a `steamAppId` — `AppEntry` (web shortcuts like Netflix) never does,
 *  so this is correctly a no-op for them; it never touches the separate getCatalog/AppEntry path
 *  at all. A missing Steam install (caller simply doesn't call this), or an installed game with
 *  no catalog row or no `steamAppId`, is left exactly as `joinLibrary` produced it.
 *
 *  Each entry is resolved independently and failures are isolated PER ENTRY, not around the
 *  whole batch: Steam actively writes and replaces this exact directory while its client (and
 *  this app) may be running, so a file `walk()` just listed can vanish before the later `mtime`
 *  read on it — a real race, not a hypothetical. Left uncaught inside a `Promise.all`, that
 *  throw would reject every OTHER game's promise too, not just the one that raced — this feature
 *  already states the house rule in art/resolve.ts ("A failed art fetch is never fatal — the
 *  tile falls back to initials"); this applies the same rule to the Steam-cache branch. */
export async function enrichLibraryArt(
  library: GameLibraryEntry[],
  cacheDir: string,
  deps: EnrichLibraryArtDeps,
): Promise<GameLibraryEntry[]> {
  return Promise.all(
    library.map(async (entry) => {
      const appId = entry.game?.steamAppId;
      if (!entry.game || !appId) return entry;
      try {
        const cache = readLibraryCache(cacheDir, appId, { walk: deps.walk, mtime: deps.mtime });
        const art = await resolveArtForEntry(entry.game.art, {
          steamAppId: appId,
          cache,
          fetchToCache: deps.fetchToCache,
          communityEnabled: false,
        });
        return { ...entry, game: { ...entry.game, art } };
      } catch (err) {
        console.warn(`[loadkit] steam-cache art lookup failed for "${entry.game.name}" (${appId})`, err);
        return entry;
      }
    }),
  );
}
