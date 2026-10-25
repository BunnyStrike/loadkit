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

/** The body of an image response, at most `max` bytes: refused up front by Content-Length, and cut off once the bytes seen pass it. */
export async function readBoundedImage(response: Response, max = MAX_IMAGE_BYTES): Promise<Buffer> {
  if (!response.ok) throw new Error(`fetch failed: ${response.status}`);
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await response.body?.cancel();
    throw new Error('image is too large');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('image has no body');
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new Error('image is too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Local copies of the release's artwork, as an art map for the Steam writer. The images are fetched side by side (one fetch per
 *  distinct image and address). One that cannot be fetched, is not the pinned bytes or cannot be saved is left out; this never throws, because a
 *  tile without artwork is still a tile. */
export async function prefetchTileArt(artwork: ModRelease['artwork'], deps: TileArtDeps): Promise<ArtMap> {
  const dir = join(deps.cacheDir, TILE_ART_DIR);
  let ready: Promise<void> | undefined;
  const prepare = () => (ready ??= mkdir(deps.cacheDir, { recursive: true }).then(() => safeDirectory(dir)));
  const saved = new Map<string, Promise<boolean>>();
  const save = (sha256: string, url: string): Promise<boolean> => {
    const key = `${sha256} ${url}`;
    let done = saved.get(key);
    if (!done) {
      const path = join(dir, `${sha256}.img`);
      done = (async () => {
        try {
          if (await regularBytes(path, MAX_IMAGE_BYTES).then((b) => digest(b) === sha256, () => false)) return true;
          const bytes = await deps.fetchBytes(url);
          if (bytes.length > MAX_IMAGE_BYTES || digest(bytes) !== sha256) return false;
          await prepare();
          await atomicBytes(path, bytes);
          return true;
        } catch {
          return false; // this image is skipped
        }
      })();
      saved.set(key, done);
    }
    return done;
  };
  const found = await Promise.all(
    SLOTS.map(async ([name, kind]) => {
      const entry = artwork[name];
      return entry && (await save(entry.sha256, entry.url)) ? ([kind, { url: join(dir, `${entry.sha256}.img`), source: entry.source }] as const) : null;
    }),
  );
  const art: ArtMap = {};
  for (const hit of found) if (hit) art[hit[0]] = hit[1];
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
