import { basename, dirname, join } from 'node:path';
import type { AssetKind } from '../../shared/types';

/** Steam's own client caches library art on disk. For an installed title this is the best
 *  source we have: no network, and no licensing question — the store's own client put the
 *  files there.
 *
 *  Measured on a real cache 2026-08-02, and BOTH shapes exist side by side in one install:
 *    flat    <appid>/header.jpg                 (older entries)
 *    nested  <appid>/<sha1>/library_header.jpg  (newer entries, renamed files)
 *  A reader that knows only one finds nothing for half the library, silently. Match on
 *  BASENAME over a recursive walk instead of assuming a path shape.
 *
 *  Sizes are HALF the documented library sizes for everything except the hero (cover is
 *  300x450 despite the filename `library_600x900.jpg`; header 460x215; logo 640 wide). Good
 *  enough to seed a tile, not good enough to upscale — see the resolution order in art/resolve.ts. */
export interface CacheDeps {
  /** All files under a directory, recursively, as absolute paths. */
  walk: (dir: string) => string[];
  mtime: (path: string) => number;
}

/** Both filename generations map to the same kind. */
const BY_BASENAME: Record<string, AssetKind> = {
  'library_capsule.jpg': 'cover-2:3',
  'library_600x900.jpg': 'cover-2:3',
  'library_header.jpg': 'capsule-wide',
  'header.jpg': 'capsule-wide',
  'library_hero.jpg': 'hero-wide',
  'logo.png': 'logo-transparent',
};

/** 40-hex sha1 + .jpg at the app-folder ROOT is the 32x32 client icon. Nested sha1 folders are
 *  containers, not icons, so the root check matters. */
const ICON_RE = /^[0-9a-f]{8,40}\.jpg$/i;

export function readLibraryCache(
  cacheDir: string,
  appId: string,
  deps: CacheDeps,
): Partial<Record<AssetKind, string>> {
  const root = join(cacheDir, appId);
  const out: Partial<Record<AssetKind, string>> = {};
  const best: Partial<Record<AssetKind, number>> = {};

  const take = (kind: AssetKind, path: string) => {
    const t = deps.mtime(path);
    if (out[kind] !== undefined && (best[kind] ?? 0) >= t) return;
    out[kind] = path;
    best[kind] = t;
  };

  for (const path of deps.walk(root)) {
    const name = basename(path);
    // library_hero_blur.jpg is 192x62 — a thumbnail of a blur, useless at any size.
    if (name === 'library_hero_blur.jpg') continue;
    const kind = BY_BASENAME[name];
    if (kind) { take(kind, path); continue; }
    if (dirname(path) === root && ICON_RE.test(name)) take('icon', path);
  }
  return out;
}
