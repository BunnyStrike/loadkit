import { useEffect, useState } from 'react';
import { isInstalledLibraryGame, libraryGameKey, type GameLibraryEntry, type LibraryGame } from '@shared/types';

export interface RecentGame {
  entry: LibraryGame;
  /** When LoadKit last launched it (ISO). */
  at: string;
}

type Recents = { key: string; at: string }[];

const NONE: { recent: RecentGame[]; loaded: boolean } = { recent: [], loaded: true };
/** Enough for a full shelf at every density; the rest of the library is on the Games tab. */
const MAX_RECENT = 12;
/** How old the cached library may get before a return to Home rescans it. The scan is heavy
 *  (every store on disk, account libraries over the network, artwork), and installs rarely
 *  change between visits to Home; the Games tab does its own full scan. */
export const LIBRARY_MAX_AGE_MS = 5 * 60 * 1000;

/** The last scan and launch log, kept across Home mounts: Home remounts on every return to the
 *  Library route, and starting from these means it has data (and a focus target) immediately
 *  instead of a dead-input wait while the library rescans. */
let cache: { library: GameLibraryEntry[]; libraryAt: number; recents: Recents } | null = null;

/** Test-only. */
export function __resetHomeGamesCache(): void {
  cache = null;
}

function join(library: GameLibraryEntry[], recents: Recents): RecentGame[] {
  const byKey = new Map(library.filter(isInstalledLibraryGame).map((e) => [libraryGameKey(e), e]));
  return recents
    .map((r) => ({ entry: byKey.get(r.key), at: r.at }))
    .filter((r): r is RecentGame => r.entry !== undefined)
    .slice(0, MAX_RECENT);
}

/**
 * Installed games LoadKit has launched, newest first, for Home's "Continue playing" banner and
 * "Recently played" shelf: the game library (getGameLibrary) joined with the local launch log
 * (getGameRecents). A launched game that has since been uninstalled drops out.
 *
 * Window focus (a player coming back from a game) refreshes only the launch log, which is a
 * small local file, so the banner shows what was just played without rescanning every store.
 * Loads are sequenced: a slower, older answer never overwrites a newer one. No bridge (tests, an
 * older preload) reads as "no games", which leaves Home exactly as it was before games joined it.
 */
export function useHomeGames(): { recent: RecentGame[]; loaded: boolean } {
  // typeof, not truthiness: the ambient type says both always exist, but an older preload or a
  // test's partial mock may lack either.
  const hasApi = typeof window.loadkit?.getGameLibrary === 'function' && typeof window.loadkit?.getGameRecents === 'function';
  const [state, setState] = useState<{ recent: RecentGame[]; loaded: boolean }>(() =>
    cache ? { recent: join(cache.library, cache.recents), loaded: true } : { recent: [], loaded: false });

  useEffect(() => {
    if (!hasApi) return;
    let live = true;
    let seq = 0;
    const publish = (my: number) => {
      if (live && my === seq && cache) setState({ recent: join(cache.library, cache.recents), loaded: true });
    };

    const loadAll = () => {
      const my = ++seq;
      Promise.all([window.loadkit.getGameLibrary(), window.loadkit.getGameRecents()])
        .then(([library, recents]) => {
          cache = { library, libraryAt: Date.now(), recents };
          publish(my);
        })
        .catch(() => { if (live && my === seq) setState((s) => ({ ...s, loaded: true })); });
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

    if (!cache || Date.now() - cache.libraryAt > LIBRARY_MAX_AGE_MS) loadAll();
    else loadRecents();
    window.addEventListener('focus', loadRecents);
    return () => { live = false; window.removeEventListener('focus', loadRecents); };
  }, [hasApi]);

  return hasApi ? state : NONE;
}
