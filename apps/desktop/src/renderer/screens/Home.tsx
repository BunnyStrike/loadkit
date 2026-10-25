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
import { isModEntry } from '../lib/modTile';
import { usePinnedGames } from '../lib/usePinnedGames';
import { BROWSE_FOCUS_KEYS, FIRST_RUN_FOCUS_KEY, FirstRun, HomeSkeleton, LibraryCards } from '../components/HomeStates';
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
 * played (here, or anywhere the synced store account saw it), a "Recently played" games shelf,
 * "Loadkit can help with", "Installed here", then a small "Apps" preview (the first non-empty of
 * Recent apps / Favorites) with an All apps button, and "Your library" cards into each tab; the
 * full app shelves live on the Apps tab (AppShelves). With nothing connected and nothing
 * installed it opens on the first run (FirstRun); while the first scan runs, a skeleton. No row is
 * ever drawn without tiles under its heading. Replaces Library's old flat category-grid browse view — search still uses the
 * plain Grid (see Library.tsx), this screen is only the no-query browse branch.
 *
 * The banner came back on 2026-09-22 in a different form from the one removed on 2026-09-04
 * (whose Open/Details buttons duplicated a tile): one Resume action, focused on open. See
 * HomeHero. It and the games shelf only appear when the caller can launch and open games.
 */
export function Home({ entries, recent, favorites, onOpen, onOpenApps, onOpenGame, onLaunchGame, onOpenGames, onOpenGuides, onOpenAccount }: {
  entries: AppEntry[];
  recent: { slug: string; at: string }[];
  favorites: string[];
  onOpen: (e: AppEntry) => void;
  onOpenApps?: () => void;
  onOpenGame?: (g: GameLibraryEntry) => void;
  onLaunchGame?: (g: LibraryGame) => Promise<LaunchOutcome> | void;
  onOpenGames?: () => void;
  onOpenGuides?: () => void;
  /** Where stores are connected (the account screen, or sign-in first). Enables the first run. */
  onOpenAccount?: () => void;
}) {
  const games = useHomeGames();
  const pins = usePinnedGames();
  // Newest pin first; a pinned game the scan doesn't know (removed, or not synced yet) has no tile to show.
  const pinnedGames = useMemo(() => {
    if (!onOpenGame) return [];
    const byKey = new Map(games.library.map((e) => [libraryGameKey(e), e]));
    return pins.keys.flatMap((k) => byKey.get(k) ?? []);
  }, [onOpenGame, games.library, pins.keys]);
  const modGames = onOpenGame ? games.mods : [];
  const recentGames = onOpenGame ? games.recent : [];
  const installedHere = onOpenGame ? games.installedHere : [];
  // One action either way: Resume launches a game installed here; a game last played elsewhere
  // opens its page, where it can be installed.
  const lead = games.recent[0];
  const hero = lead && (lead.entry.installed ? onLaunchGame : onOpenGame) ? lead : undefined;
  // Before the first scan answers there's nothing honest to show for games: a skeleton holds
  // their place. Only for a caller that shows games at all.
  const scanning = !!onOpenGame && games.available && !games.loaded;
  // Nothing installed and no store connected: the library is empty, not unknown.
  const firstRun = !!onOpenGame && !!onOpenAccount && games.available && games.loaded && games.summary.total === 0;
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
  // "Your library" cards replace the bare "Apps" heading + All apps button that used to stand in
  // for an empty apps preview (a label with no tiles: the 2026-10-19 empty-Home report). They are
  // also Home's focus target of last resort. The Apps card is left out when the preview's own
  // All apps button is there.
  const appsCard = !appsPreview && entries.length > 0 ? onOpenApps : undefined;
  const gamesCard = onOpenGame ? onOpenGames : undefined;
  const browseFocus = gamesCard ? BROWSE_FOCUS_KEYS.games : appsCard ? BROWSE_FOCUS_KEYS.apps
    : onOpenGuides ? BROWSE_FOCUS_KEYS.guides : undefined;
  const firstNonEmpty = recentGames.length > 0 ? 'recent-games'
    : pinnedGames.length > 0 ? 'pinned'
    : modGames.length > 0 ? 'mods'
    : helpWith.length > 0 ? 'help-with'
      : installedHere.length > 0 ? 'installed-here'
        : appsPreview ? 'apps-preview' : undefined;
  // Unpinning from a tile takes that tile with it, and with the last one the whole shelf. Main
  // pushes the shrunk list at once (before its network send), so focus is handed off on the render
  // that drops the tile, never after the request: to what remains of the shelf, else the next shelf
  // down, the one above, the banner's Resume, the Browse cards, or the top bar.
  const pendingUnpin = useRef<string | null>(null);
  useEffect(() => {
    const key = pendingUnpin.current;
    if (key === null || pinnedGames.some((e) => libraryGameKey(e) === key)) return;
    pendingUnpin.current = null;
    setFocus(pinnedGames.length > 0 ? shelfFocusKey('pinned')
      : modGames.length > 0 ? shelfFocusKey('mods')
      : helpWith.length > 0 ? shelfFocusKey('help-with')
        : installedHere.length > 0 ? shelfFocusKey('installed-here')
          : appsPreview ? shelfFocusKey('apps-preview')
            : recentGames.length > 0 ? shelfFocusKey('recent-games')
              : hero ? HOME_RESUME_FOCUS_KEY
                : browseFocus ?? TOPBAR_SETTINGS_FOCUS_KEY);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinnedGames]);
  const unpin = (gameKey: string) => {
    pendingUnpin.current = gameKey;
    // A refused unpin changes nothing, so there is no handoff to wait for.
    void pins.setPinned(gameKey, false).then((ok) => { if (!ok) pendingUnpin.current = null; });
  };
  // Initial focus waits for the game library (bounded by GAMES_FOCUS_WAIT_MS), so a player with
  // a game to continue lands on Resume rather than on an app tile the banner then appears above.
  const gamesSettled = games.loaded || waitedForGames;
  const initialFocus = !gamesSettled ? undefined
    : hero ? HOME_RESUME_FOCUS_KEY
      : firstRun ? FIRST_RUN_FOCUS_KEY
        : firstNonEmpty !== undefined ? shelfFocusKey(firstNonEmpty)
          : browseFocus;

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
        {scanning ? <HomeSkeleton /> : null}
        {hero ? (
          <HomeHero game={hero} onResume={(g) => { if (g.entry.installed) return onLaunchGame?.(g.entry); }}
            onView={(g) => onOpenGame?.(g.entry)} />
        ) : null}
        {firstRun && onOpenAccount ? <FirstRun onConnect={onOpenAccount} onAddGame={onOpenGames} /> : null}
        <div className={hero || scanning || firstRun ? '' : 'pt-6'}>
          {recentGames.length > 0 && onOpenGame ? (
            <ShelfRow title="Recently played" focusKey={shelfFocusKey('recent-games')}>
              {recentGames.map((g) => (
                <div key={libraryGameKey(g.entry)} className="shrink-0">
                  <RecentGameTile game={g} onSelect={(x) => onOpenGame(x.entry)} />
                </div>
              ))}
            </ShelfRow>
          ) : null}
          {pinnedGames.length > 0 && onOpenGame ? (
            <ShelfRow title="Pinned" focusKey={shelfFocusKey('pinned')}>
              {pinnedGames.map((e) => (
                <div key={libraryGameKey(e)} className="shrink-0">
                  <RecentGameTile game={{ entry: e }} onSelect={(x) => onOpenGame(x.entry)}
                    menuItems={[
                      { label: isModEntry(e) ? 'Mod details' : 'Game details', onSelect: () => onOpenGame(e) },
                      { label: 'Unpin', onSelect: () => unpin(libraryGameKey(e)) },
                    ]} />
                </div>
              ))}
            </ShelfRow>
          ) : null}
          {pins.notice && <p role="status" className="px-shell pb-2 text-[0.8em] text-muted">{pins.notice}</p>}
          {modGames.length > 0 && onOpenGame ? (
            <ShelfRow title="Mods" focusKey={shelfFocusKey('mods')}>
              {modGames.map((e) => (
                <div key={libraryGameKey(e)} className="shrink-0">
                  <RecentGameTile game={{ entry: e }} onSelect={(x) => onOpenGame(x.entry)} />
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
          {installedHere.length > 0 && onOpenGame ? (
            <ShelfRow title="Installed here" focusKey={shelfFocusKey('installed-here')}>
              {installedHere.map((e) => (
                <div key={libraryGameKey(e)} className="shrink-0">
                  <RecentGameTile game={{ entry: e }} onSelect={(x) => onOpenGame(x.entry)} />
                </div>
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
          ) : null}
          {scanning || firstRun ? null : (
            <LibraryCards summary={games.available ? games.summary : undefined}
              onOpenGames={gamesCard} onOpenApps={appsCard} onOpenGuides={onOpenGuides} />
          )}
        </div>
      </div>
    </FocusProvider>
  );
}
