import type { DeviceClassSlug, GameEntry, InstalledGame, LibraryGame } from '../shared/types';

// Which GameEntry field carries each store's id. A steam-scanned InstalledGame must only ever
// match a row by steamAppId, never by a coincidentally-equal epicId/gogId on the same row —
// keying the lookup per-store (rather than one shared id→game map) makes that structurally true
// instead of relying on callers to get it right. Adding a fourth store (e.g. 'amazon') is a
// ONE-LINE addition here, not a new branch in joinLibrary.
const STORE_ID_FIELD = {
  steam: 'steamAppId',
  epic: 'epicId',
  gog: 'gogId',
  // No GameEntry field carries a manual id (manual games aren't catalog rows), so this maps to
  // 'id' purely to satisfy the Record — the lookup Map built from it is never populated for
  // 'manual' (no GameEntry.id happens to equal a manual InstalledGame.appId by construction), so
  // a manual entry always resolves to game: null. That's the intended behavior, not a bug.
  manual: 'id',
} as const satisfies Record<InstalledGame['store'], keyof GameEntry>;

function buildLookup(games: GameEntry[]): Record<InstalledGame['store'], Map<string, GameEntry>> {
  const lookup = Object.fromEntries(
    (Object.keys(STORE_ID_FIELD) as InstalledGame['store'][]).map((store) => [store, new Map<string, GameEntry>()]),
  ) as Record<InstalledGame['store'], Map<string, GameEntry>>;
  for (const g of games) {
    for (const store of Object.keys(STORE_ID_FIELD) as InstalledGame['store'][]) {
      const id = g[STORE_ID_FIELD[store]] as string | undefined;
      if (id) lookup[store].set(id, g);
    }
  }
  return lookup;
}

/** Join a local disk scan (any store) to the catalog. Games with no catalog row are KEPT — you
 *  own them, we just have nothing to say yet. An honest empty state beats a hidden one. */
export function joinLibrary(
  installed: InstalledGame[],
  games: GameEntry[],
  deviceClass: DeviceClassSlug,
): LibraryGame[] {
  const lookup = buildLookup(games);
  return [...installed]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => {
      const game = lookup[entry.store].get(entry.appId) ?? null;
      return {
        installed: entry,
        game,
        applicableRecipes: (game?.recipes ?? []).filter((r) => r.appliesTo.includes(deviceClass)),
      };
    });
}
