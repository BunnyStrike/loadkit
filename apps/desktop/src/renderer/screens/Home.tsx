import { useEffect, useMemo, useRef } from 'react';
import { useSetAtom } from 'jotai';
import { useFocusable, setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { FocusProvider } from '../lib/FocusProvider';
import { focusedEntryAtom } from '../lib/focusedEntry';
import { Shelf } from '../components/Shelf';

/** Every shelf's Norigin key is derived from its own stable identity (`shelf-recent`,
 *  `shelf-favorites`, `shelf-cat-<category>`), never from its position. Norigin registers a
 *  focus key ONCE, at mount (`useFocusable`'s register effect has no deps), so a key that moved
 *  to whichever shelf happened to be first non-empty — the previous `home-first-shelf` scheme —
 *  left two mounted shelves believing they owned the same key the moment Recent/Favorites
 *  arrived after the catalog: the newcomer's registration overwrote the category shelf's, that
 *  shelf's tiles stayed parented to a key it no longer held, and unmounting it deleted the
 *  newcomer's registration. Initial focus targets the first non-empty shelf by ITS key instead. */
export const shelfFocusKey = (shelfKey: string): string => `shelf-${shelfKey}`;

/**
 * Steam Big Picture-style browse: Recent / Favorites / per-category shelves, activated directly
 * (no intermediate hero banner — its OPEN/DETAILS buttons duplicated what activating a tile
 * already does, and it ate vertical space better spent on tiles; removed 2026-09-04). Replaces
 * Library's old flat category-grid browse view — search still uses the plain Grid (see
 * Library.tsx), this screen is only the no-query browse branch.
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

  // Focus the first non-empty shelf once, when entries first arrive — mirrors Library's old
  // grid-focus-on-mount behavior (see Library.tsx's initial-focus comments for the hardware
  // regression this guards against: nothing focused, arrow keys no-op). Once only, on purpose:
  // a Recent shelf arriving above the catalog a moment later must not yank focus off the tile
  // the user is already on — it just becomes reachable with UP.
  const didFocus = useRef(false);
  useEffect(() => {
    if (firstNonEmpty !== undefined && !didFocus.current) {
      didFocus.current = true;
      setFocus(shelfFocusKey(firstNonEmpty));
    }
  }, [firstNonEmpty]);

  return (
    <FocusProvider value={focusKey}>
      <div ref={ref} className="screen-in">
        <div className="pt-6">
          {shelves.map((s) => (
            <Shelf key={s.key} title={s.title} entries={s.items}
              focusKey={shelfFocusKey(s.key)}
              onSelect={onOpen} onFocusEntry={(e) => setFocused(e)} favoriteIds={favoriteIds}
              featuredId={s.featuredId} />
          ))}
        </div>
      </div>
    </FocusProvider>
  );
}
