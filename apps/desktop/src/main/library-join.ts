import type { OwnedGogGame } from '../shared/gog';
import type { OwnedSteamGame } from '../shared/steam';
import type { ModLibraryMod } from '../shared/mods';
import { modLibraryEntry, type ModBase } from '../shared/mod-entry';
import type { DeviceClassSlug, GameEntry, InstalledGame, LibraryGame, GameLibraryEntry } from '../shared/types';

// Which GameEntry field carries each store's id. A steam-scanned InstalledGame must only ever
// match a row by steamAppId, never by a coincidentally-equal epicId/gogId on the same row —
// keying the lookup per-store (rather than one shared id→game map) makes that structurally true
// instead of relying on callers to get it right. Adding a fourth store (e.g. 'amazon') is a
// ONE-LINE addition here, not a new branch in joinLibrary.
const STORE_ID_FIELD = {
  steam: 'steamAppId',
  epic: 'epicId',
  gog: 'gogId',
  battlenet: 'battleNetId',
  // No GameEntry field carries a manual id — manual games aren't catalog rows and must NEVER be
  // joined to one. This entry exists ONLY to satisfy `satisfies Record<store, keyof GameEntry>`;
  // it is never consulted for a real match. (GameEntry.id is a MANDATORY field, unlike the
  // optional steamAppId/epicId/gogId, so buildLookup would actually populate lookup['manual']
  // with every catalog game keyed by its real id if this were used for matching — joinLibrary
  // special-cases 'manual' below specifically to avoid that.)
  manual: 'id',
  // Mods are not catalog games either: they join the library through `joinModEntries`, after the game join.
  mod: 'id',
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

/** A game both managed by Loadkit and scanned from Heroic keeps only the managed entry, flagged
 *  `alsoIn: 'heroic'`. Heroic-only Epic games are untouched. Idempotent. */
export function preferManagedEpic(installed: InstalledGame[]): InstalledGame[] {
  const managed = new Set(installed.filter(g => g.store === 'epic' && g.managed).map(g => g.appId));
  if (managed.size === 0) return installed;
  const alsoHeroic = new Set(installed.filter(g => g.store === 'epic' && !g.managed && managed.has(g.appId)).map(g => g.appId));
  return installed.filter(g => !(g.store === 'epic' && !g.managed && managed.has(g.appId)))
    .map(g => g.store === 'epic' && g.managed && (alsoHeroic.has(g.appId) || g.alsoIn) ? { ...g, alsoIn: 'heroic' as const } : g);
}

/** Join a local disk scan (any store) to the catalog. Games with no catalog row are KEPT — you
 *  own them, we just have nothing to say yet. An honest empty state beats a hidden one. */
export function joinLibrary(installed: InstalledGame[], games: GameEntry[], deviceClass: DeviceClassSlug): LibraryGame[];
export function joinLibrary(installed: InstalledGame[], games: GameEntry[], deviceClass: DeviceClassSlug, owned: OwnedSteamGame[], gog?: OwnedGogGame[], epic?: OwnedGogGame[]): GameLibraryEntry[];
export function joinLibrary(
  installed: InstalledGame[],
  games: GameEntry[],
  deviceClass: DeviceClassSlug,
  owned: OwnedSteamGame[] = [],
  gog: OwnedGogGame[] = [],
  epic: OwnedGogGame[] = [],
): GameLibraryEntry[] {
  installed = preferManagedEpic(installed);
  const lookup = buildLookup(games);
  const ownership = new Map(owned.map((entry) => [entry.appId, entry]));
  const gogOwnership = new Map(gog.map(entry => [entry.appId, { ...entry, store: 'gog' as const }]));
  const epicOwnership = new Map(epic.map(entry => [entry.appId, { ...entry, store: 'epic' as const }]));
  const rows: GameLibraryEntry[] = installed.map((entry) => {
    const game = entry.store === 'manual' || entry.store === 'mod' ? null : (lookup[entry.store].get(entry.appId) ?? null);
    const ownedGame = entry.store === 'steam' ? ownership.get(entry.appId) : entry.store === 'gog' ? gogOwnership.get(entry.appId) : entry.store === 'epic' ? epicOwnership.get(entry.appId) : undefined;
    if (entry.store === 'steam') ownership.delete(entry.appId);
    if (entry.store === 'gog') gogOwnership.delete(entry.appId);
    if (entry.store === 'epic') epicOwnership.delete(entry.appId);
    return {
      installed: entry,
      ...(entry.alsoIn ? { alsoIn: entry.alsoIn } : {}),
      ...(ownedGame ? { owned: ownedGame } : {}),
      game,
      applicableRecipes: (game?.recipes ?? []).filter((r) => r.appliesTo.includes(deviceClass)),
    };
  });
  for (const ownedGame of ownership.values()) {
    const game = lookup.steam.get(ownedGame.appId) ?? null;
    rows.push({ installed: null, owned: ownedGame, game,
      applicableRecipes: (game?.recipes ?? []).filter((r) => r.appliesTo.includes(deviceClass)) });
  }
  for (const ownedGame of gogOwnership.values()) {
    const game = lookup.gog.get(ownedGame.appId) ?? null;
    rows.push({ installed: null, owned: ownedGame, game,
      applicableRecipes: (game?.recipes ?? []).filter(r => r.appliesTo.includes(deviceClass)) });
  }
  for (const ownedGame of epicOwnership.values()) {
    const game = lookup.epic.get(ownedGame.appId) ?? null;
    rows.push({ installed: null, owned: ownedGame, game, applicableRecipes: (game?.recipes ?? []).filter(r => r.appliesTo.includes(deviceClass)) });
  }
  return rows.sort((a, b) => (a.installed?.name ?? a.owned!.name).localeCompare(b.installed?.name ?? b.owned!.name));
}

/** The base game every mod needs today. */
const BASE_GAME_KEY = 'steam:70';

/** Half-Life as mods see it: installed here (and where), and the art its own tile draws. The art comes from whichever row Half-Life has
 *  (installed or only owned), else from the catalog's game, so a mod has Half-Life's art even where Half-Life is not installed. */
export function modBase(rows: GameLibraryEntry[], games: GameEntry[]): ModBase {
  const row = rows.find((r) => `${r.installed?.store ?? r.owned?.store ?? 'steam'}:${(r.installed ?? r.owned)!.appId}` === BASE_GAME_KEY);
  const game = row?.game ?? games.find((g) => g.steamAppId === '70');
  return {
    ...(row?.installed ? { installDir: row.installed.installDir } : {}),
    art: { ...(row?.storeMetadata?.cover ? { 'cover-2:3': { url: row.storeMetadata.cover } } : {}), ...game?.art },
  };
}

/**
 * Mods in the library, as tiles next to the games. A mod shows when it is in the account library or installed here (the caller passes
 * only those); see `modLibraryEntry` for what an entry holds. Returns `rows` plus the mod entries, sorted by name.
 */
export function joinModEntries(rows: GameLibraryEntry[], mods: ModLibraryMod[], games: GameEntry[] = []): GameLibraryEntry[] {
  if (mods.length === 0) return rows;
  const base = modBase(rows, games);
  return [...rows, ...mods.map((m) => modLibraryEntry(m, base))].sort((a, b) => (a.installed?.name ?? a.owned!.name).localeCompare(b.installed?.name ?? b.owned!.name));
}
