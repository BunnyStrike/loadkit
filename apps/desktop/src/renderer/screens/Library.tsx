import { useEffect, useMemo, useRef } from 'react';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry, GameLibraryEntry, LibraryGame } from '@shared/types';
import { Grid } from '../components/Grid';
import { FocusProvider } from '../lib/FocusProvider';
import { LIBRARY_GRID_FOCUS_KEY as GRID_FOCUS_KEY, TOPBAR_SETTINGS_FOCUS_KEY } from '../lib/focusKeys';
import { Home } from './Home';
import { AppShelves } from '../components/AppShelves';
import { Screen } from '../components/Screen';
import type { LaunchOutcome } from '../lib/useLaunchHint';

const RETRY_FOCUS_KEY = 'library-retry';

/**
 * Shown when the catalog could not be loaded. This screen exists because the alternative —
 * what shipped — was a skeleton grid that spun forever: `loading` was driven purely by whether
 * a promise had settled, so a request that never settled left a console device sitting on
 * placeholder tiles with no message, no reason, and nothing to press. A launcher must always
 * resolve to a state the user can act on.
 */
function CatalogError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="rounded-tile border border-line bg-surface/40 px-6 py-14 text-center">
      <p className="font-display text-[1.05em] text-fg">Couldn&rsquo;t load your library.</p>
      <p className="mt-1 text-[0.85em] text-muted">{message}</p>
      {onRetry && <RetryButton onRetry={onRetry} />}
    </div>
  );
}

// Its own component so the Norigin registration exists only when the button does: a hook paired
// with a conditional `<button ref>` registers a node-less focusable (layout 0,0, no ring) that
// steals D-pad focus — the empty-Shelf / Games Remove-button bug class.
function RetryButton({ onRetry }: { onRetry: () => void }) {
  const { ref, focused } = useFocusable({ focusKey: RETRY_FOCUS_KEY, onEnterPress: onRetry });
  return (
    <button ref={ref} onClick={onRetry}
      className={`focus-ring mt-5 rounded-sm2 border border-line bg-surface px-5 py-2
        font-display text-[0.82em] uppercase tracking-wider ${focused ? 'is-focused' : ''}`}>
      Try again
    </button>
  );
}

function SkeletonGrid() {
  return (
    <div className="grid gap-[var(--gap)]" style={{ gridTemplateColumns: 'repeat(auto-fill, var(--tile))' }}>
      {Array.from({ length: 10 }).map((_, i) => (
        <div key={i} className="skeleton aspect-[2/3] rounded-tile border border-line" style={{ width: 'var(--tile)' }} />
      ))}
    </div>
  );
}

export function Library({ entries, loading, error, onRetry, onOpen, favorites, recent, query = '', source, onOpenGame, onLaunchGame, onOpenApps, browse = 'home' }: {
  entries: AppEntry[]; loading?: boolean; error?: string; onRetry?: () => void;
  /** Where `entries` came from. `seed` means the live fetch failed and these are the bundled
   *  offline list, which the screen must SAY rather than presenting as the live catalog — a
   *  populated grid used to be indistinguishable from a successful load, which cost real
   *  debugging time on hardware and could show a list the backend no longer serves (LOAD-20).
   *  Undefined = unknown; the notice stays hidden rather than guessing. */
  source?: 'live' | 'seed';
  onOpen: (e: AppEntry) => void; favorites?: string[];
  /** 'home' browses Home (games first, a small apps preview); 'apps' browses the full app shelves. */
  browse?: 'home' | 'apps';
  /** Home's "All apps" button. */
  onOpenApps?: () => void;
  /** Passed through to Home's Recently played shelf and Continue-playing banner. */
  onOpenGame?: (g: GameLibraryEntry) => void; onLaunchGame?: (g: LibraryGame) => Promise<LaunchOutcome> | void;
  /** Recent-launch slugs from the backend (see shared/types.ts LibraryData.recent), threaded
   *  through to Home's Recent shelf. Not used on the search-results path. */
  recent?: { slug: string; at: string }[];
  /** Owned by App and rendered by the TopBar's SearchField — see components/SearchField.tsx for
   *  why the box is not in this screen any more. */
  query?: string;
}) {
  const filtered = useMemo(
    () => entries.filter((e) => e.name.toLowerCase().includes(query.toLowerCase())),
    [entries, query]);
  const favSet = useMemo(() => new Set(favorites ?? []), [favorites]);

  const { ref, focusKey } = useFocusable({
    focusKey: 'library-root', trackChildren: true, saveLastFocusedChild: true, forceFocus: true,
  });

  // Unconditional focus on mount, matching every other screen (Detail.tsx, Settings.tsx,
  // RecipeView.tsx, Games.tsx) — without this, an empty catalog at mount (0 published apps is
  // a real, observed state) left NOTHING focused: Norigin then has no origin to navigate from
  // and arrow/D-pad presses silently no-op. We were previously relying on Norigin's "nothing
  // focused" fallback picking a candidate anyway — that was undefined behaviour and stopped
  // happening under Chromium 150 (Electron 43), which is exactly how this shipped unnavigable.
  //
  // This used to target the ROOT (trackChildren delegating down to the first focusable
  // descendant). Measured on real hardware via CDP with an empty catalog: focus landed on the
  // root — an empty `<div>` — and stayed there; every arrow press no-opped. A container only
  // delegates focus if it already has a registered focusable child at the moment setFocus
  // resolves, so it's not a substitute for targeting a real element. Focus a leaf the user can
  // act on directly instead: the TopBar's Settings button, which exists in every display mode for
  // the whole time this screen is mounted. (Not the search field: since the top-bar redesign it
  // mounts only while search is open or non-empty, and focusing a key nothing owns leaves
  // Norigin on a ghost key with no origin.)
  //
  // Gated to entries.length === 0: when entries exist, browse is Home now, and Home owns initial
  // focus itself (setFocus(shelfFocusKey(firstNonEmpty)), via its own mount effect). An earlier
  // version of this fired unconditionally and had to be a useLayoutEffect to reliably beat Home's
  // plain useEffect (React fires child effects before parent effects on mount, so an unconditional
  // parent effect here would otherwise race Home's and could win, silently stealing focus back to
  // the search field the instant entries load) — that coupled two files' effect *types* through a
  // comment, fragile to a future refactor of either side. Gating removes the race entirely: this
  // effect now only ever fires when Home has nothing to focus (empty catalog), so there is nothing
  // for it to steal focus from. Mount-empty-then-populate still works — this fires on the empty
  // mount, then Home's own effect moves focus to the first shelf once entries arrive.
  // The empty dep array is the whole point of the paragraph above: adding `entries.length`, as
  // exhaustive-deps asks, re-runs this the moment the catalog loads and steals focus back from
  // Home — the exact race the gating was introduced to remove.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (entries.length === 0) setFocus(TOPBAR_SETTINGS_FOCUS_KEY); }, []);

  // Auto-focus the search-results grid once a query is active and results exist — NOT on every
  // keystroke, so retyping a search query doesn't yank focus back mid-typing. Scoped to `query`
  // being set: the no-query browse view is Home now, and Home owns its own initial-focus effect
  // (focusing its first shelf) the same way this effect used to focus the grid directly (safe
  // because the grid only exists once entries.length > 0, i.e. exactly when this effect fires,
  // so the child it delegates to is guaranteed to be there). If the catalog is (still) empty
  // this effect never fires — the unconditional search-focus effect above is what keeps the
  // screen navigable in that case.
  const didAutoFocusRef = useRef(false);
  useEffect(() => {
    if (query && entries.length > 0 && !didAutoFocusRef.current) {
      didAutoFocusRef.current = true;
      setFocus(GRID_FOCUS_KEY);
    }
  }, [query, entries]);

  // A failed catalog load is the one state with a single obviously-useful action, so put focus
  // on it rather than leaving the user to find it. Declared AFTER the mount effect above so it
  // wins the initial render when the failure is already known.
  const onHome = browse === 'home' && !query;
  const failed = !loading && !!error && entries.length === 0;
  useEffect(() => { if (failed && !onHome) setFocus(RETRY_FOCUS_KEY); }, [failed, onHome]);

  // Home (the no-query browse view) puts its shelves directly under the TopBar, Steam Big
  // Picture-style: no page title, and none of the apps catalog's loading/failed/offline states —
  // those belong to Apps (spec §2/§3). Home renders even while the catalog loads or has failed
  // (it only needs entries for its apps preview), so a catalog failure never hides the user's
  // games. The Apps tab and search results keep the "Apps" heading and those states.
  const showHeading = !onHome;

  return (
    <FocusProvider value={focusKey}>
      <Screen ref={ref} width="bleed" className="px-shell">
        {showHeading && (
          <div className="mb-8">
            <h1 className="font-display text-[2.1em] font-bold leading-none tracking-tight">Apps</h1>
            <p className="mt-2 text-[0.85em] text-muted">
              {loading ? 'Loading your library…' : `${entries.length} ${entries.length === 1 ? 'app' : 'apps & shortcuts'} ready to launch`}
            </p>
          </div>
        )}

        {/* Rendered above the grid, not instead of it: the apps ARE usable offline (they are
            web/flatpak entries with their own launch paths), so the notice explains what the
            list is rather than replacing it. Hidden entirely on the happy path. */}
        {!onHome && !loading && source === 'seed' && entries.length > 0 && (
          <div
            role="status"
            className="mb-6 rounded-tile border border-line bg-surface/40 px-5 py-3 text-[0.85em] text-muted"
          >
            Offline — showing the bundled list. These apps ship with Loadkit and may be out of
            date; it will refresh once the catalog is reachable.
          </div>
        )}

        {onHome ? (
          <Home entries={entries} recent={recent ?? []} favorites={favorites ?? []} onOpen={onOpen}
            onOpenApps={onOpenApps} onOpenGame={onOpenGame} onLaunchGame={onLaunchGame} />
        ) : loading ? (
          <SkeletonGrid />
        ) : failed ? (
          <CatalogError message={error!} onRetry={onRetry} />
        ) : query ? (
          filtered.length === 0 ? (
            <div className="rounded-tile border border-line bg-surface/40 px-6 py-14 text-center">
              <p className="font-display text-[1.05em] text-fg">No results.</p>
              <p className="mt-1 text-[0.85em] text-muted">Nothing matches &ldquo;{query}&rdquo;.</p>
            </div>
          ) : (
            <Grid focusKey={GRID_FOCUS_KEY} entries={filtered} onSelect={onOpen} renderFavorited={(e) => favSet.has(e.id)} />
          )
        ) : (
          <AppShelves entries={entries} recent={recent ?? []} favorites={favorites ?? []} onOpen={onOpen}
            recentTitle="Recent apps" />
        )}
      </Screen>
    </FocusProvider>
  );
}
