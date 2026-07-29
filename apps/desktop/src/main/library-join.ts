import type { DeviceClassSlug, GameEntry, InstalledGame, LibraryGame } from '../shared/types';

/** Join the local Steam scan to the catalog. Games with no catalog row are KEPT — you own
 *  them, we just have nothing to say yet. An honest empty state beats a hidden one. */
export function joinLibrary(
  installed: InstalledGame[],
  games: GameEntry[],
  deviceClass: DeviceClassSlug,
): LibraryGame[] {
  const bySteamAppId = new Map<string, GameEntry>();
  for (const g of games) {
    if (g.steamAppId) bySteamAppId.set(g.steamAppId, g);
  }
  return [...installed]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => {
      const game = bySteamAppId.get(entry.appId) ?? null;
      return {
        installed: entry,
        game,
        applicableRecipes: (game?.recipes ?? []).filter((r) => r.appliesTo.includes(deviceClass)),
      };
    });
}
