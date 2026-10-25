import { atom } from 'jotai';
import type { GameLibraryEntry, GameStatus, InstalledGame } from '@shared/types';
import { libraryGameKey, libraryIdentity } from '@shared/types';
import { worksOnAppleSilicon } from '../../shared/apple-silicon';

export type StoreKey = InstalledGame['store'];
export type StatusFilter = 'all' | 'installed' | 'not-installed' | 'has-fixes' | 'pinned';
export type PlatformFilter = 'all' | 'mac' | 'windows' | 'linux' | 'unknown' | 'as-verified' | 'as-reported';
export type SortKey = 'last-played' | 'name';
/** Show: games, mods, or both. */
export type KindFilter = 'all' | 'games' | 'mods';

export interface GamesFilter {
  kind: KindFilter;
  status: StatusFilter;
  store: 'all' | StoreKey;
  platform: PlatformFilter;
  sort: SortKey;
}

export const DEFAULT_GAMES_FILTER: GamesFilter = { kind: 'all', status: 'all', store: 'all', platform: 'all', sort: 'last-played' };

/** Session-only: lives in the jotai store, never persisted. */
export const gamesFilterAtom = atom<GamesFilter>(DEFAULT_GAMES_FILTER);

/** Sort is a view choice, not a filter: "Clear filters" leaves it alone. */
export function isFilterActive(f: GamesFilter): boolean {
  return f.kind !== 'all' || f.status !== 'all' || f.store !== 'all' || f.platform !== 'all';
}

function matchesPlatform(entry: GameLibraryEntry, platform: PlatformFilter): boolean {
  if (platform === 'all') return true;
  const { store } = libraryIdentity(entry);
  if (platform === 'as-verified') return worksOnAppleSilicon(entry.game?.appleSilicon, store, 'verified');
  if (platform === 'as-reported') return worksOnAppleSilicon(entry.game?.appleSilicon, store, 'reported');
  if (platform === 'unknown') return !entry.storeMetadata?.platforms;
  return entry.storeMetadata?.platforms?.includes(platform === 'mac' ? 'macos' : platform) ?? false;
}

function matchesKind(entry: GameLibraryEntry, kind: KindFilter): boolean {
  if (kind === 'all') return true;
  return (libraryIdentity(entry).store === 'mod') === (kind === 'mods');
}

function matchesStatus(entry: GameLibraryEntry, status: StatusFilter, statuses: Record<string, GameStatus>, pinned: Set<string>): boolean {
  switch (status) {
    case 'all': return true;
    case 'installed': return entry.installed !== null;
    case 'not-installed': return entry.installed === null;
    case 'has-fixes': return (statuses[libraryGameKey(entry)]?.unappliedFixes ?? 0) > 0;
    case 'pinned': return pinned.has(libraryGameKey(entry));
  }
}

function lastPlayedMs(entry: GameLibraryEntry, recents: Record<string, string>): number | null {
  const iso = recents[libraryGameKey(entry)]
    ?? entry.installed?.lastPlayedAt
    ?? entry.owned?.lastPlayedAt;
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(ms) ? null : ms;
}

const byName = (a: GameLibraryEntry, b: GameLibraryEntry) =>
  libraryIdentity(a).name.localeCompare(libraryIdentity(b).name);

export function applyGamesFilter(
  entries: GameLibraryEntry[], f: GamesFilter, statuses: Record<string, GameStatus>, recents: Record<string, string>, pinned: Set<string>,
): GameLibraryEntry[] {
  const kept = entries.filter((e) =>
    matchesKind(e, f.kind)
    && matchesStatus(e, f.status, statuses, pinned)
    && (f.store === 'all' || libraryIdentity(e).store === f.store)
    && matchesPlatform(e, f.platform));
  if (f.sort === 'name') return kept.sort(byName);
  return kept.sort((a, b) => {
    const am = lastPlayedMs(a, recents); const bm = lastPlayedMs(b, recents);
    if (am === null && bm === null) return byName(a, b);
    if (am === null) return 1;
    if (bm === null) return -1;
    return bm - am || byName(a, b);
  });
}
