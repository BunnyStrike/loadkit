import type { AssetKind, GameLibraryEntry, InstalledGame, ResolvedAsset } from '@shared/types';

/** How each store is named in the UI. */
export const STORE_LABEL: Record<InstalledGame['store'], string> = {
  steam: 'Steam', epic: 'Epic', gog: 'GOG', battlenet: 'Battle.net', manual: 'Added',
};

/** A library game's art: the catalog's curated assets, with the store's own cover as the 2:3
 *  fallback when the catalog has none. One definition for every screen that draws a game. */
export function gameArt(entry: GameLibraryEntry): Partial<Record<AssetKind, ResolvedAsset>> {
  return { ...(entry.storeMetadata?.cover ? { 'cover-2:3': { url: entry.storeMetadata.cover } } : {}), ...entry.game?.art };
}
