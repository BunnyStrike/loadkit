import type { ModLibraryMod } from './mods';
import type { AssetKind, GameLibraryEntry, LibraryGame, ResolvedAsset } from './types';

const OWN_ART: Array<['cover' | 'capsule' | 'hero' | 'logo', AssetKind]> = [
  ['cover', 'cover-2:3'], ['capsule', 'capsule-wide'], ['hero', 'hero-wide'], ['logo', 'logo-transparent'],
];

/**
 * A mod as a library entry, so it can be listed, opened and pinned like a game. `base` is the game it needs (Half-Life), when it is
 * installed here: it lends the folder an installed mod reports, and its art to any picture the mod does not bring. An installed mod
 * has `installed`; one that is only in the library has `installed: null` and an owned-style record. Mods never carry recipes or a
 * catalog game row: they are not games, and nothing that launches or fixes a game reads them.
 */
export function modLibraryEntry(m: ModLibraryMod, base: LibraryGame | undefined): GameLibraryEntry {
  const art: Partial<Record<AssetKind, ResolvedAsset>> = {
    ...(base?.storeMetadata?.cover ? { 'cover-2:3': { url: base.storeMetadata.cover } } : {}),
    ...base?.game?.art,
  };
  for (const [from, kind] of OWN_ART) {
    const url = m.about?.artwork[from];
    if (url) art[kind] = { url };
  }
  const mod = { inLibrary: m.inLibrary, halfLifeInstalled: !!base, catalogState: m.catalogState, ...(m.about ? { about: m.about } : {}), art };
  return m.installed
    ? { installed: { appId: m.modId, name: m.title, installDir: base?.installed.installDir ?? '', store: 'mod' }, game: null, applicableRecipes: [], mod }
    : { installed: null, owned: { appId: m.modId, name: m.title, store: 'mod' }, game: null, applicableRecipes: [], mod };
}
