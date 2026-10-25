import { mkdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ModRelease } from '../../shared/mods';
import type { AssetKind } from '../../shared/types';
import { atomicBytes, digest, regularBytes, safeDirectory } from '../apply/mod-files';
import type { ArtMap } from '../steam/artwork';

/**
 * A mod's Steam artwork, fetched BEFORE Steam is closed. Changing Steam's files happens in a short window with Steam down
 * (see steam/closed-changes.ts), and nothing may use the network inside it. So each pinned image is downloaded here, checked
 * against the hash the signed catalog gives, kept in Loadkit's art cache by that hash, and the Steam writer is handed only
 * paths to those files. While Steam is closed it can read nothing else (readTileArt).
 */

/** The catalog's artwork names, and the Steam library slot each fills. */
const SLOTS: Array<[keyof ModRelease['artwork'], AssetKind]> = [
  ['cover', 'cover-2:3'],
  ['capsule', 'capsule-wide'],
  ['hero', 'hero-wide'],
  ['logo', 'logo-transparent'],
  ['icon', 'icon'],
];
const TILE_ART_DIR = 'tiles';
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

export interface TileArtDeps {
  /** Loadkit's art cache folder. */
  cacheDir: string;
  fetchBytes(url: string): Promise<Buffer>;
}

/** Local copies of the release's artwork, as an art map for the Steam writer. An image that cannot be fetched, is not the
 *  pinned bytes or cannot be saved is left out; this never throws, because a tile without artwork is still a tile. */
export async function prefetchTileArt(artwork: ModRelease['artwork'], deps: TileArtDeps): Promise<ArtMap> {
  const art: ArtMap = {};
  const dir = join(deps.cacheDir, TILE_ART_DIR);
  let ready = false;
  for (const [name, kind] of SLOTS) {
    const entry = artwork[name];
    if (!entry) continue;
    const path = join(dir, `${entry.sha256}.img`);
    try {
      let have = await regularBytes(path, MAX_IMAGE_BYTES).then((b) => digest(b) === entry.sha256, () => false);
      if (!have) {
        const bytes = await deps.fetchBytes(entry.url);
        if (bytes.length > MAX_IMAGE_BYTES || digest(bytes) !== entry.sha256) continue;
        if (!ready) {
          await mkdir(deps.cacheDir, { recursive: true });
          await safeDirectory(dir);
          ready = true;
        }
        await atomicBytes(path, bytes);
        have = true;
      }
      art[kind] = { url: path, source: entry.source };
    } catch {
      /* this image is skipped */
    }
  }
  return art;
}

/** The only file reader the Steam writer gets for artwork: a file Loadkit saved in its art cache, never a URL. */
export function readTileArt(cacheDir: string): (url: string) => Promise<Buffer> {
  const root = resolve(cacheDir, TILE_ART_DIR);
  return async (url) => {
    const inside = isAbsolute(url) && resolve(url) === url && relative(root, url).split(sep)[0] !== '..' && url.startsWith(root + sep);
    if (!inside) throw new Error('Artwork must come from Loadkit’s own art cache');
    return regularBytes(url, MAX_IMAGE_BYTES);
  };
}
