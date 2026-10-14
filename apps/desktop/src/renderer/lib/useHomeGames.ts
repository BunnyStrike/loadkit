import { useEffect, useState } from 'react';
import { helpWithGames } from './gameHelp';
import { withoutCatalogGuidance } from './unavailable-catalog';
import { isInstalledLibraryGame, libraryGameKey, type GameCatalogStatus, type GameLibraryEntry, type LibraryGame } from '@shared/types';

export interface RecentGame {
  entry: LibraryGame;
  /** When LoadKit last launched it (ISO). */
  at: string;
}

type Recents = { key: string; at: string }[];

interface HomeGames { recent: RecentGame[]; helpWith: GameLibraryEntry[]; loaded: boolean }

const NONE: HomeGames = { recent: [], helpWith: [], loaded: true };
/** Enough for a full shelf at every density; the rest of the library is on the Games tab. */
const MAX_RECENT = 12;
/** How old the cached library may get before a return to Home rescans it. The scan is heavy
 *  (every store on disk, account libraries over the network, artwork), and installs rarely
 *  change between visits to Home; the Games tab does its own full scan. */
export const LIBRARY_MAX_AGE_MS = 5 * 60 * 1000;

/** The last scan and launch log, kept across Home mounts: Home remounts on every return to the
 *  Library route, and starting from these means it has data (and a focus target) immediately
 *  instead of a dead-input wait while the library rescans. */
let cache: { library: GameLibraryEntry[]; libraryAt: number; recents: Recents; catalog?: string } | null = null;

/** What about the game catalog decides which games have fixes. Not `refreshing`, `errorCode` or
 *  the check times: main announces a change when a refresh starts and again when it ends, even
 *  when nothing new arrived, and each of those would otherwise cost a full library scan. */
function catalogIdentity(s: GameCatalogStatus | null | undefined): string {
  return s ? JSON.stringify([s.mode, s.source, s.version, s.issuedAt, s.expiresAt, s.policyFresh, s.freshnessReason]) : 'none';
}

/** Test-only. */
export function __resetHomeGamesCache(): void {
  cache = null;
}

/** Every installed game with a known last-played time, newest first. A time comes from LoadKit's
 *  own launch log or from the store's record (Steam's LastPlayed, InstalledGame.lastPlayedAt),
 *  whichever is newer: most players start games from Steam, and a Home that only counted
 *  launches made inside LoadKit showed no games at all for them. */
function join(library: GameLibraryEntry[], recents: Recents): RecentGame[] {
  const logged = new Map(recents.map((r) => [r.key, r.at]));
  const out: RecentGame[] = [];
  for (const entry of library) {
    if (!isInstalledLibraryGame(entry)) continue;
    const times = [logged.get(libraryGameKey(entry)), entry.installed.lastPlayedAt]
      .filter((t): t is string => typeof t === 'string' && !Number.isNaN(Date.parse(t)));
    if (times.length === 0) continue;
    const at = times.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
    out.push({ entry, at });
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, MAX_RECENT);
}

function snapshot(c: { library: GameLibraryEntry[]; recents: Recents }): HomeGames {
  return { recent: join(c.library, c.recents), helpWith: helpWithGames(c.library), loaded: true };
}

/**
 * Installed games with a known last-played time, newest first, for Home's "Continue playing"
 * banner and "Recently played" shelf: the game library (getGameLibrary, which carries Steam's own
 * LastPlayed) joined with LoadKit's local launch log (getGameRecents). An uninstalled game drops
 * out. A game played from Steam shows up after the next library scan (LIBRARY_MAX_AGE_MS).
 *
 * Window focus (a player coming back from a game) refreshes only the launch log, which is a
 * small local file, so the banner shows what was just played without rescanning every store.
 * A game catalog change (a new signed catalog, or guidance turning read-only) rescans, since it
 * changes which games "Loadkit can help with" and their fix counts — checked on every catalog
 * event and on mount (a change while Home was away), against the catalog the cache was built
 * from, so a refresh that brought nothing new costs no scan. A failed scan keeps the games
 * but drops their catalog guidance, as the Games tab does, and marks the cache stale.
 * Loads are sequenced: a slower, older answer never overwrites a newer one. No bridge (tests, an
 * older preload) reads as "no games", which leaves Home exactly as it was before games joined it.
 */
export function useHomeGames(): HomeGames {
  // typeof, not truthiness: the ambient type says both always exist, but an older preload or a
  // test's partial mock may lack either.
  const hasApi = typeof window.loadkit?.getGameLibrary === 'function' && typeof window.loadkit?.getGameRecents === 'function';
  const [state, setState] = useState<HomeGames>(() =>
    cache ? snapshot(cache) : { recent: [], helpWith: [], loaded: false });

  useEffect(() => {
    if (!hasApi) return;
    let live = true;
    let seq = 0;
    const publish = (my: number) => {
      if (live && my === seq && cache) setState(snapshot(cache));
    };

    const status = () => typeof window.loadkit.getGameCatalogStatus === 'function'
      ? Promise.resolve(window.loadkit.getGameCatalogStatus()).catch(() => null) : Promise.resolve(undefined);
    const loadAll = () => {
      const my = ++seq;
      Promise.all([window.loadkit.getGameLibrary(), window.loadkit.getGameRecents(), status()])
        .then(([library, recents, catalog]) => {
          cache = { library, libraryAt: Date.now(), recents, catalog: catalog === undefined ? undefined : catalogIdentity(catalog) };
          publish(my);
        })
        .catch(() => {
          if (!live || my !== seq) return;
          if (!cache) { setState((s) => ({ ...s, loaded: true })); return; }
          cache = { ...cache, library: cache.library.map((row) => withoutCatalogGuidance(row)), libraryAt: 0 };
          publish(my);
        });
    };
    const loadRecents = () => {
      if (!cache) return loadAll();
      const my = ++seq;
      window.loadkit.getGameRecents()
        .then((recents) => {
          if (cache) cache = { ...cache, recents };
          publish(my);
        })
        .catch(() => {});
    };
    // No status API (an older preload, a partial test mock): every event rescans.
    const onCatalog = () => {
      void status().then((catalog) => {
        if (!live) return;
        if (catalog?.refreshing) return; // the event that ends the refresh decides
        if (!cache || catalog === undefined || cache.catalog === undefined || catalogIdentity(catalog) !== cache.catalog) loadAll();
      });
    };

    if (!cache || Date.now() - cache.libraryAt > LIBRARY_MAX_AGE_MS) loadAll();
    else { loadRecents(); if (cache.catalog !== undefined) onCatalog(); }
    window.addEventListener('focus', loadRecents);
    const offCatalog = window.loadkit.onGameCatalogChanged?.(onCatalog);
    return () => { live = false; window.removeEventListener('focus', loadRecents); offCatalog?.(); };
  }, [hasApi]);

  return hasApi ? state : NONE;
}
