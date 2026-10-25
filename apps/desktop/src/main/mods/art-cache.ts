import type { ModAbout, ModRelease } from '../../shared/mods';
import { DISPLAY_ART, prefetchTileArt, verifiedArtFiles, type TileArtDeps } from './tile-art';

/** Mod artwork for the renderer. The renderer never asks a publisher for an image: main fetches each catalog image once, checks it against
 *  the signed hash (the same code and cache as a Steam tile's art, mods/tile-art.ts), and hands out an address of the saved file. An image
 *  that is not saved yet has no address, and the page draws Half-Life's art instead. */
export interface ModArt {
  /** Addresses of the release's images that are saved and verified. Nothing from the publisher is ever in it. */
  urls(release: ModRelease): ModAbout['artwork'];
  /** Fetch what is missing, in the background. Calls close together for the same release share one fetch; one that failed is tried again only after a while. */
  ensure(releases: ModRelease[]): void;
}

const RETRY_AFTER_MS = 10 * 60 * 1000;

export function createModArt(deps: TileArtDeps & { toUrl(path: string): string; now?(): number }): ModArt {
  const now = deps.now ?? Date.now;
  const running = new Set<string>();
  const triedAt = new Map<string, number>();
  const urls: ModArt['urls'] = (release) => {
    const files = verifiedArtFiles(release.artwork, deps.cacheDir);
    const out: ModAbout['artwork'] = {};
    for (const [name, path] of Object.entries(files) as [keyof ModAbout['artwork'], string][]) out[name] = deps.toUrl(path);
    return out;
  };
  return {
    urls,
    ensure(releases) {
      for (const release of releases) {
        // Everything the page draws is already saved: nothing to do (an icon, which only Steam tiles use, is fetched with the tile).
        const pinned = DISPLAY_ART.filter((name) => release.artwork[name]);
        if (pinned.length === 0 || Object.keys(verifiedArtFiles(release.artwork, deps.cacheDir)).length === pinned.length) continue;
        const key = `${release.modId}:${release.releaseId}`;
        if (running.has(key) || now() - (triedAt.get(key) ?? -Infinity) < RETRY_AFTER_MS) continue;
        running.add(key);
        triedAt.set(key, now());
        void prefetchTileArt(release.artwork, deps)
          .catch((e) => deps.warn?.(`artwork for ${release.modId} could not be fetched: ${e instanceof Error ? e.message : String(e)}`))
          .finally(() => running.delete(key));
      }
    },
  };
}
