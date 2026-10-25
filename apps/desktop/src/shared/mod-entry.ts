import type { ModAbout, ModLibraryMod } from './mods';
import type { AssetKind, GameLibraryEntry, ResolvedAsset } from './types';

const OWN_ART: Array<[keyof ModAbout['artwork'], AssetKind]> = [
  ['cover', 'cover-2:3'], ['capsule', 'capsule-wide'], ['hero', 'hero-wide'], ['logo', 'logo-transparent'],
];

/** The game every mod needs, as far as a mod's entry cares: whether it is installed here (and where), and the art it is drawn with. */
export interface ModBase {
  /** The game's folder when it is installed on this device. */
  installDir?: string;
  /** What Half-Life's own tile draws, installed here or not. */
  art: Partial<Record<AssetKind, ResolvedAsset>>;
}

/** A mod's art: its own verified images, and for any it has none of, the base game's, so a tile is never blank. One definition for the
 *  tile, the Mods tab's rows and the mod's page. */
export function composeModArt(base: ModBase['art'], own: ModAbout['artwork'] | undefined): Partial<Record<AssetKind, ResolvedAsset>> {
  const art = { ...base };
  for (const [from, kind] of OWN_ART) {
    const url = own?.[from];
    if (url) art[kind] = { url };
  }
  return art;
}

/**
 * A mod as a library entry, so it can be listed, opened and pinned like a game. An installed mod has `installed` (the base game's folder);
 * one that is only in the library has `installed: null` and an owned-style record. Mods never carry recipes or a catalog game row: they
 * are not games, and nothing that launches or fixes a game reads them.
 */
export function modLibraryEntry(m: ModLibraryMod, base: ModBase): GameLibraryEntry {
  const mod = { inLibrary: m.inLibrary, halfLifeInstalled: base.installDir !== undefined, catalogState: m.catalogState, ...(m.about ? { about: m.about } : {}), art: composeModArt(base.art, m.about?.artwork) };
  return m.installed
    ? { installed: { appId: m.modId, name: m.title, installDir: base.installDir ?? '', store: 'mod' }, game: null, applicableRecipes: [], mod }
    : { installed: null, owned: { appId: m.modId, name: m.title, store: 'mod' }, game: null, applicableRecipes: [], mod };
}
