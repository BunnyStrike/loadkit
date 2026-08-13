import { useEffect, useMemo, useRef } from 'react';
import { useSetAtom } from 'jotai';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { focusedEntryAtom } from '../lib/focusedEntry';
import { FeaturedHero } from '../components/FeaturedHero';
import { Shelf } from '../components/Shelf';

const HOME_FIRST_SHELF = 'home-first-shelf';

/**
 * Steam Big Picture-style browse: a pinned, focus-following hero above Recent / Favorites /
 * per-category shelves. Replaces Library's old flat category-grid browse view — search still
 * uses the plain Grid (see Library.tsx), this screen is only the no-query browse branch.
 */
export function Home({ entries, recent, favorites, onOpen }: {
  entries: AppEntry[];
  recent: { slug: string; at: string }[];
  favorites: string[];
  onOpen: (e: AppEntry) => void;
}) {
  const setFocused = useSetAtom(focusedEntryAtom);
  const favSet = useMemo(() => new Set(favorites), [favorites]);
  const byId = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);

  // Newest first — `recent` entries come from the backend as { slug, at } pairs, joined against
  // the loaded catalog (a slug with no matching catalog entry, e.g. a since-removed app, is
  // silently dropped rather than rendered as a broken tile).
  const recentEntries = useMemo(
    () => [...recent]
      .sort((a, b) => b.at.localeCompare(a.at))
      .map((r) => byId.get(r.slug))
      .filter((e): e is AppEntry => Boolean(e)),
    [recent, byId],
  );
  const favoriteEntries = useMemo(() => entries.filter((e) => favSet.has(e.id)), [entries, favSet]);

  // Group by category (first-appearance order), same grouping Library used to do itself.
  const groups = useMemo(() => {
    const order: string[] = [];
    const map = new Map<string, AppEntry[]>();
    for (const e of entries) {
      if (!map.has(e.category)) { map.set(e.category, []); order.push(e.category); }
      map.get(e.category)!.push(e);
    }
    return order.map((cat) => ({ cat, items: map.get(cat)! }));
  }, [entries]);

  const { ref, focusKey } = useFocusable({ trackChildren: true, saveLastFocusedChild: true });

  // Focus the first non-empty shelf once entries are available — mirrors Library's old
  // grid-focus-on-mount behavior (see Library.tsx's initial-focus comments for the hardware
  // regression this guards against: nothing focused, arrow keys no-op).
  const didFocus = useRef(false);
  useEffect(() => {
    if (entries.length > 0 && !didFocus.current) {
      didFocus.current = true;
      setFocus(HOME_FIRST_SHELF);
    }
  }, [entries]);

  const favoriteIds = favorites;
  // Recent's own first tile is the lead item — the most recently played/opened entry — rendered
  // via FocusableTile's larger 'featured' variant (Shelf's `featuredId`) so the home reads as
  // more than a flat uniform 2:3 grid. Every other shelf, and every other tile in Recent itself,
  // stays the standard size.
  const shelves: { key: string; title: string; items: AppEntry[]; featuredId?: string }[] = [
    { key: 'recent', title: 'Recent', items: recentEntries, featuredId: recentEntries[0]?.id },
    { key: 'favorites', title: 'Favorites', items: favoriteEntries },
    ...groups.map((g) => ({ key: `cat-${g.cat}`, title: g.cat, items: g.items })),
  ];
  const firstNonEmpty = shelves.find((s) => s.items.length > 0)?.key;

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="screen-in">
        {/* `onOpen` navigates to the Detail screen — the hero's "Details" action always calls
            it, and its primary action falls through to it whenever the focused entry isn't
            confirmed installed (see FeaturedHero's own doc comment for the installed/not-
            installed split). Up from the first shelf's row reaches the hero's two buttons
            through Norigin's ordinary geometry-based navigation: they render above the shelves
            in the DOM/layout and register as focusables under this screen's own FocusProvider
            (below), the same way FocusableTile does inside Shelf's — no extra setFocus wiring
            needed for that direction. */}
        <FeaturedHero onOpen={onOpen} favoriteIds={favoriteIds} />
        <div className="pt-6">
          {shelves.map((s) => (
            <Shelf key={s.key} title={s.title} entries={s.items}
              focusKey={s.key === firstNonEmpty ? HOME_FIRST_SHELF : `shelf-${s.key}`}
              onSelect={onOpen} onFocusEntry={(e) => setFocused(e)} favoriteIds={favoriteIds}
              featuredId={s.featuredId} />
          ))}
        </div>
      </div>
    </FocusProvider>
  );
}
