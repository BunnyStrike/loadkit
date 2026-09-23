import { useEffect, useState } from 'react';
import { isInstalledLibraryGame, libraryGameKey, type LibraryGame } from '@shared/types';

export interface RecentGame {
  entry: LibraryGame;
  /** When LoadKit last launched it (ISO). */
  at: string;
}

const NONE: { recent: RecentGame[]; loaded: boolean } = { recent: [], loaded: true };
/** Enough for a full shelf at every density; the rest of the library is on the Games tab. */
const MAX_RECENT = 12;

/**
 * Installed games LoadKit has launched, newest first, for Home's "Continue playing" banner and
 * "Recently played" shelf. Joins the game library (getGameLibrary) with the local launch log
 * (getGameRecents); a launched game that has since been uninstalled drops out.
 *
 * Refetches when the window regains focus, which is when a player comes back from a game, so
 * the banner already shows what they just played. No bridge (tests, an older preload) reads as
 * "no games", which leaves Home exactly as it was before games joined it.
 */
export function useHomeGames(): { recent: RecentGame[]; loaded: boolean } {
  // typeof, not truthiness: the ambient type says both always exist, but an older preload or a
  // test's partial mock may lack either.
  const hasApi = typeof window.loadkit?.getGameLibrary === 'function' && typeof window.loadkit?.getGameRecents === 'function';
  const [state, setState] = useState<{ recent: RecentGame[]; loaded: boolean }>({ recent: [], loaded: false });
  useEffect(() => {
    if (!hasApi) return;
    let live = true;
    const load = () => {
      Promise.all([window.loadkit.getGameLibrary(), window.loadkit.getGameRecents()])
        .then(([library, recents]) => {
          const byKey = new Map(library.filter(isInstalledLibraryGame).map((e) => [libraryGameKey(e), e]));
          const recent = recents
            .map((r) => ({ entry: byKey.get(r.key), at: r.at }))
            .filter((r): r is RecentGame => r.entry !== undefined)
            .slice(0, MAX_RECENT);
          if (live) setState({ recent, loaded: true });
        })
        .catch(() => { if (live) setState((s) => ({ ...s, loaded: true })); });
    };
    load();
    window.addEventListener('focus', load);
    return () => { live = false; window.removeEventListener('focus', load); };
  }, [hasApi]);
  return hasApi ? state : NONE;
}
