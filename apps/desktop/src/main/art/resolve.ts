import { ASSET_KINDS, type AssetKind, type ResolvedAsset } from '../../shared/types';
import type { ArtMap } from '../steam/artwork';
import { artUrlFor } from './protocol';

export interface ArtContext {
  steamAppId?: string;
  /** Output of readLibraryCache — absolute paths, already keyed by kind. */
  cache: Partial<Record<AssetKind, string>>;
  /** Downloads a ref to <userData>/loadkit/art-cache/ and returns the local path. */
  fetchToCache: (ref: string) => Promise<string>;
  /** OFF until SteamGridDB's API terms have been read. */
  communityEnabled: boolean;
}

/** Resolve every kind to something the renderer and the Steam writer can both use.
 *
 *  Precedence: art WE host wins; then the user's own Steam librarycache (no network, no
 *  licensing question — Steam's client put those files there); then a community ref, and only
 *  when explicitly enabled. A kind that resolves to nothing is DROPPED, never emitted with an
 *  empty url — an <img src=""> fires a spurious error and the initials tile is the intended
 *  fallback anyway.
 *
 *  Cache art is half-resolution for every kind except the hero (see librarycache.ts). It is
 *  passed through at its native size; nothing upscales it. */
export async function resolveArtForEntry(art: ArtMap, ctx: ArtContext): Promise<ArtMap> {
  const out: ArtMap = {};
  for (const kind of ASSET_KINDS) {
    const asset: ResolvedAsset | undefined = art[kind];

    if (asset?.url) { out[kind] = asset; continue; }

    const cached = ctx.cache[kind];
    // Served over the loadkit-art:// custom protocol (see art/protocol.ts), NOT file:// —
    // Chromium blocks file:// subresources from the http:// origin the renderer loads in dev,
    // and the custom-scheme handler enforces its own path-allowlist guard besides.
    if (cached) { out[kind] = { ...asset, url: artUrlFor(cached), source: 'steam-cache' }; continue; }

    if (asset?.ref && ctx.communityEnabled) {
      try {
        out[kind] = { ...asset, url: await ctx.fetchToCache(asset.ref) };
      } catch {
        // A failed art fetch is never fatal — the tile falls back to initials.
      }
    }
  }
  return out;
}
