import { useEffect, useMemo, useRef } from 'react';
import { useSetAtom } from 'jotai';
import { setFocus } from '@noriginmedia/norigin-spatial-navigation';
import type { AppEntry } from '@shared/types';
import { focusedEntryAtom } from '../lib/focusedEntry';
import { shelfFocusKey } from '../lib/focusKeys';
import { Shelf } from './Shelf';

export interface AppShelf { key: string; title: string; items: AppEntry[]; featuredId?: string }

/** Recent apps, Favorites, then one shelf per catalog category (first-appearance order).
 *  `recent` entries are { slug, at } pairs joined against the catalog, newest first; a slug with
 *  no catalog entry (a since-removed app) is dropped rather than rendered as a broken tile. The
 *  Recent shelf's first tile is the lead item, rendered as the larger 'featured' variant. */
export function appShelfList(
  entries: AppEntry[], recent: { slug: string; at: string }[], favorites: string[], recentTitle = 'Recent',
): AppShelf[] {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const favSet = new Set(favorites);
  const recentEntries = [...recent]
    .sort((a, b) => b.at.localeCompare(a.at))
    .map((r) => byId.get(r.slug))
    .filter((e): e is AppEntry => Boolean(e));
  const order: string[] = [];
  const map = new Map<string, AppEntry[]>();
  for (const e of entries) {
    if (!map.has(e.category)) { map.set(e.category, []); order.push(e.category); }
    map.get(e.category)!.push(e);
  }
  return [
    { key: 'recent', title: recentTitle, items: recentEntries, featuredId: recentEntries[0]?.id },
    { key: 'favorites', title: 'Favorites', items: entries.filter((e) => favSet.has(e.id)) },
    ...order.map((cat) => ({ key: `cat-${cat}`, title: cat, items: map.get(cat)! })),
  ];
}

export function AppShelves({ entries, recent, favorites, onOpen, recentTitle }: {
  entries: AppEntry[]; recent: { slug: string; at: string }[]; favorites: string[];
  onOpen: (e: AppEntry) => void; recentTitle?: string;
}) {
  const setFocused = useSetAtom(focusedEntryAtom);
  const shelves = useMemo(
    () => appShelfList(entries, recent, favorites, recentTitle),
    [entries, recent, favorites, recentTitle]);
  // Focus the first non-empty shelf once, when entries first arrive (Home does the same for its
  // own shelves): nothing focused leaves a controller with nothing to move. Once only, so a
  // Recent shelf arriving later does not yank focus off the tile the user is already on.
  const firstKey = shelves.find((x) => x.items.length > 0)?.key;
  const didFocus = useRef(false);
  useEffect(() => {
    if (firstKey !== undefined && !didFocus.current) {
      didFocus.current = true;
      setFocus(shelfFocusKey(firstKey));
    }
  }, [firstKey]);
  return (
    <>
      {shelves.map((s) => (
        <Shelf key={s.key} title={s.title} entries={s.items} focusKey={shelfFocusKey(s.key)}
          onSelect={onOpen} onFocusEntry={(e) => setFocused(e)} favoriteIds={favorites}
          featuredId={s.featuredId} />
      ))}
    </>
  );
}
