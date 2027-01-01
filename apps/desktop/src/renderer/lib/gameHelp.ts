import type { GameLibraryEntry } from '@shared/types';

/** The number the Games grid prints as "N fixes available" — one definition, so Home's
 *  "Loadkit can help with" shelf and the grid can never disagree. */
export function fixCount(entry: GameLibraryEntry): number {
  return offered(entry).length;
}
/** A tester's own unverified recipe is not something Loadkit offers, so it is never counted. */
const offered = (entry: GameLibraryEntry) => entry.applicableRecipes.filter((recipe) => recipe.trust !== 'unverified');

const WORD: Record<string, [string, string]> = {
  fix: ['FIX', 'FIXES'], patch: ['PATCH', 'PATCHES'], mod: ['MOD', 'MODS'],
};

/** "2 FIXES" / "1 PATCH" / "3 MODS": the whole count, worded by the category with the most
 *  recipes. An unknown category (newer catalog than this binary) is worded as a fix. */
export function helpBadge(entry: GameLibraryEntry): string | null {
  const n = fixCount(entry);
  if (n === 0) return null;
  const tally = new Map<string, number>();
  for (const recipe of offered(entry)) {
    const key = Object.hasOwn(WORD, recipe.category) ? recipe.category : 'fix';
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  const top = [...tally.entries()].sort((a, b) => b[1] - a[1])[0][0];
  return `${n} ${WORD[top][n === 1 ? 0 : 1]}`;
}

/** Owned games Loadkit has recipes for: installed first, then by recipe count. Empty when the
 *  catalog is read-only — those counts are guidance Loadkit cannot apply. */
export function helpWithGames(library: GameLibraryEntry[], max = 12): GameLibraryEntry[] {
  return library
    .filter((e) => fixCount(e) > 0 && e.catalogStatus?.mode !== 'read-only')
    .sort((a, b) => Number(b.installed !== null) - Number(a.installed !== null) || fixCount(b) - fixCount(a))
    .slice(0, max);
}
