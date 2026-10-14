import { useEffect, useMemo, useRef, useState } from 'react';
import { useSetAtom } from 'jotai';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import { libraryGameKey, type AppEntry, type GameLibraryEntry, type LibraryGame } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { focusedEntryAtom } from '../lib/focusedEntry';
import { Shelf, ShelfRow } from '../components/Shelf';
import { appShelfList } from '../components/AppShelves';
import { shelfFocusKey, TOPBAR_SETTINGS_FOCUS_KEY } from '../lib/focusKeys';
import { HomeHero, HOME_RESUME_FOCUS_KEY } from '../components/HomeHero';
import { RecentGameTile } from '../components/RecentGameTile';
import { HelpWithTile } from '../components/HelpWithTile';
import { useHomeGames } from '../lib/useHomeGames';
import type { LaunchOutcome } from '../lib/useLaunchHint';

/** How long initial focus waits for the game library before settling on the app shelves. The
 *  scan is usually quick; this only bounds a slow or stuck one, since nothing focused leaves a
 *  controller with nothing to move. */
const GAMES_FOCUS_WAIT_MS = 1500;

export { shelfFocusKey };

const ALL_APPS_FOCUS_KEY = 'home::all-apps';

/** Its own component so the Norigin registration exists only when the button does (the same
 *  pattern as Library's RetryButton): a hook paired with a conditional node registers a
 *  node-less focusable that steals D-pad focus. */
function AllAppsButton({ onOpenApps }: { onOpenApps: () => void }) {
  const { ref, focused } = useFocusable({ focusKey: ALL_APPS_FOCUS_KEY, onEnterPress: onOpenApps });
  return (
    <button ref={ref} onClick={onOpenApps}
      className={`focus-ring rounded-sm2 border border-line bg-surface px-4 py-1
        font-display text-[0.75em] uppercase tracking-wider ${focused ? 'is-focused' : ''}`}>
      All apps
    </button>
  );
}

/**
 * Steam Big Picture-style browse, games first: a "Continue playing" banner for the last game
 * launched, a "Recently played" games shelf, then a small "Apps" preview (the first non-empty of
 * Recent apps / Favorites) with an All apps button; the full app shelves live on the Apps tab
 * (AppShelves). Replaces Library's old flat category-grid browse view — search still uses the
 * plain Grid (see Library.tsx), this screen is only the no-query browse branch.
 *
 * The banner came back on 2026-09-22 in a different form from the one removed on 2026-09-04
 * (whose Open/Details buttons duplicated a tile): one Resume action, focused on open. See
 * HomeHero. It and the games shelf only appear when the caller can launch and open games.
 */
export function Home({ entries, recent, favorites, onOpen, onOpenApps, onOpenGame, onLaunchGame }: {
  entries: AppEntry[];
  recent: { slug: string; at: string }[];
  favorites: string[];
  onOpen: (e: AppEntry) => void;
  onOpenApps?: () => void;
  onOpenGame?: (g: GameLibraryEntry) => void;
  onLaunchGame?: (g: LibraryGame) => Promise<LaunchOutcome> | void;
}) {
  const games = useHomeGames();
  const recentGames = onOpenGame ? games.recent : [];
  const hero = onLaunchGame ? games.recent[0] : undefined;
  const [waitedForGames, setWaitedForGames] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setWaitedForGames(true), GAMES_FOCUS_WAIT_MS);
    return () => clearTimeout(t);
  }, []);

  const setFocused = useSetAtom(focusedEntryAtom);
  const { ref, focusKey } = useFocusable({ trackChildren: true, saveLastFocusedChild: true });

  // The apps preview is the first non-empty of Recent and Favorites; category shelves are the
  // Apps tab's job. Recent's lead tile keeps the larger 'featured' variant.
  const appsPreview = useMemo(
    () => appShelfList(entries, recent, favorites, 'Apps').slice(0, 2).find((x) => x.items.length > 0),
    [entries, recent, favorites]);
  const helpWith = onOpenGame ? games.helpWith : [];
  // With no recent/favorite apps (first run, a Mac without store games) the Apps row would be
  // empty, leaving Home with nothing to focus: show the All apps button on its own instead.
  const allAppsOnly = !appsPreview && entries.length > 0 && !!onOpenApps;
  const firstNonEmpty = recentGames.length > 0 ? 'recent-games'
    : helpWith.length > 0 ? 'help-with'
      : appsPreview ? 'apps-preview' : undefined;
  // Initial focus waits for the game library (bounded by GAMES_FOCUS_WAIT_MS), so a player with
  // a game to continue lands on Resume rather than on an app tile the banner then appears above.
  const gamesSettled = games.loaded || waitedForGames;
  const initialFocus = !gamesSettled ? undefined
    : hero ? HOME_RESUME_FOCUS_KEY
      : firstNonEmpty !== undefined ? shelfFocusKey(firstNonEmpty)
        : allAppsOnly ? ALL_APPS_FOCUS_KEY : undefined;

  // Focus the first non-empty shelf once, when entries first arrive — mirrors Library's old
  // grid-focus-on-mount behavior (see Library.tsx's initial-focus comments for the hardware
  // regression this guards against: nothing focused, arrow keys no-op). Once only, on purpose:
  // a Recent shelf arriving above the catalog a moment later must not yank focus off the tile
  // the user is already on — it just becomes reachable with UP.
  const didFocus = useRef(false);
  // Nothing of Home's own to focus at mount — no apps yet and no settled game library: put focus
  // on the top bar's Settings button so a controller has an origin (nothing focused and every
  // D-pad press no-ops; see Library.tsx). Not one-shot: the effect below still moves focus once
  // a game or shelf arrives. Declared first so, on a mount that already has a target, it skips.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (entries.length === 0 && initialFocus === undefined) setFocus(TOPBAR_SETTINGS_FOCUS_KEY); }, []);
  useEffect(() => {
    if (initialFocus !== undefined && !didFocus.current) {
      didFocus.current = true;
      setFocus(initialFocus);
    }
  }, [initialFocus]);

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="screen-in">
        {hero && onLaunchGame ? <HomeHero game={hero} onResume={(g) => onLaunchGame(g.entry)} /> : null}
        <div className={hero ? '' : 'pt-6'}>
          {recentGames.length > 0 && onOpenGame ? (
            <ShelfRow title="Recently played" focusKey={shelfFocusKey('recent-games')}>
              {recentGames.map((g) => (
                <div key={`${g.entry.installed.store}:${g.entry.installed.appId}`} className="shrink-0">
                  <RecentGameTile game={g} onSelect={(x) => onOpenGame(x.entry)} />
                </div>
              ))}
            </ShelfRow>
          ) : null}
          {helpWith.length > 0 && onOpenGame ? (
            <ShelfRow title="Loadkit can help with" focusKey={shelfFocusKey('help-with')}>
              {helpWith.map((e) => (
                <div key={libraryGameKey(e)} className="shrink-0"><HelpWithTile entry={e} onSelect={onOpenGame} /></div>
              ))}
            </ShelfRow>
          ) : null}
          {appsPreview ? (
            <Shelf title="Apps" entries={appsPreview.items} focusKey={shelfFocusKey('apps-preview')}
              onSelect={onOpen} onFocusEntry={(e) => setFocused(e)} favoriteIds={favorites}
              featuredId={appsPreview.featuredId}
              trailing={onOpenApps ? (
                // Parented to Home, not the shelf, so the shelf's own focus delegation lands on a tile.
                <FocusProvider value={focusKey}><AllAppsButton onOpenApps={onOpenApps} /></FocusProvider>
              ) : undefined} />
          ) : allAppsOnly && onOpenApps ? (
            <section className="mb-8">
              <div className="mb-3 flex items-center gap-4 px-shell">
                <h2 className="font-display text-[0.9em] font-semibold uppercase tracking-[0.14em] text-muted">Apps</h2>
                <AllAppsButton onOpenApps={onOpenApps} />
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </FocusProvider>
  );
}
